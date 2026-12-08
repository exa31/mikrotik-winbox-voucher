use crate::models::Neighbor;
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio::time::{sleep, Instant};

const MNDP_PORT: u16 = 5678;

/// Classic 4-byte MNDP probe + WinBox 4 8-byte MNDP probe (TLV type 6, len 0).
const PROBE_CLASSIC: [u8; 4] = [0x00, 0x00, 0x00, 0x00];
const PROBE_WINBOX4: [u8; 8] = [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00];

#[derive(Debug, Clone)]
struct LocalLanIface {
    ip: Ipv4Addr,
    broadcast: Ipv4Addr,
}

/// Enumerate active non-loopback IPv4 LAN interfaces (skipping /32 point-to-point VPNs).
fn get_lan_interfaces() -> Vec<LocalLanIface> {
    let mut out = Vec::new();
    let mut seen_ips = HashSet::new();

    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let if_addrs::IfAddr::V4(v4) = iface.addr {
                let ip = v4.ip;
                let mask = u32::from(v4.netmask);
                // Skip /32 point-to-point VPN tunnels (e.g. Tailscale utun) and link-local 169.254.x.x
                if mask == u32::MAX || ip.is_link_local() || ip.is_unspecified() {
                    continue;
                }
                if seen_ips.insert(ip) {
                    let bcast = Ipv4Addr::from(u32::from(ip) | !mask);
                    out.push(LocalLanIface {
                        ip,
                        broadcast: bcast,
                    });
                }
            }
        }
    }

    out
}

fn create_udp_socket(bind_ip: Ipv4Addr, port: u16) -> Result<UdpSocket, String> {
    let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))
        .map_err(|e| format!("Gagal membuat UDP socket: {e}"))?;
    let _ = sock.set_reuse_address(true);
    #[cfg(unix)]
    let _ = sock.set_reuse_port(true);
    sock.set_broadcast(true)
        .map_err(|e| format!("Gagal mengaktifkan UDP broadcast: {e}"))?;
    sock.set_nonblocking(true)
        .map_err(|e| format!("Gagal set nonblocking: {e}"))?;

    let addr = SocketAddrV4::new(bind_ip, port);
    sock.bind(&addr.into())
        .map_err(|e| format!("Gagal bind UDP {bind_ip}:{port}: {e}"))?;

    let std_sock: std::net::UdpSocket = sock.into();
    UdpSocket::from_std(std_sock).map_err(|e| format!("Gagal wrap Tokio UDP socket: {e}"))
}

pub fn parse_mndp_packet(data: &[u8], src_ip: IpAddr) -> Option<Neighbor> {
    // MNDP header is 4 bytes (2 bytes type/version + 2 bytes seq)
    if data.len() < 4 {
        return None;
    }

    let mut info = Neighbor {
        ip: match src_ip {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => v6.to_string(),
        },
        mac: String::new(),
        identity: "MikroTik Router".to_string(),
        version: String::new(),
        board: String::new(),
        interface: String::new(),
        platform: String::new(),
        software_id: String::new(),
        uptime_secs: None,
    };

    let mut idx = 4usize;
    let mut parsed_tlv = false;

    while idx + 4 <= data.len() {
        let tlv_type = u16::from_be_bytes([data[idx], data[idx + 1]]);
        let tlv_len = u16::from_be_bytes([data[idx + 2], data[idx + 3]]) as usize;
        idx += 4;

        if idx + tlv_len > data.len() {
            break;
        }
        let val = &data[idx..idx + tlv_len];
        idx += tlv_len;
        parsed_tlv = true;

        match tlv_type {
            1 => {
                // MAC address
                info.mac = val
                    .iter()
                    .map(|b| format!("{b:02X}"))
                    .collect::<Vec<_>>()
                    .join(":");
            }
            5 => {
                // Identity
                let s = String::from_utf8_lossy(val).trim().to_string();
                if !s.is_empty() {
                    info.identity = s;
                }
            }
            7 => {
                // Version
                info.version = String::from_utf8_lossy(val).trim().to_string();
            }
            8 => {
                // Platform
                info.platform = String::from_utf8_lossy(val).trim().to_string();
            }
            10 if val.len() == 4 => {
                // Uptime in seconds (little-endian)
                info.uptime_secs = Some(u32::from_le_bytes([val[0], val[1], val[2], val[3]]));
            }
            11 => {
                // Software ID
                info.software_id = String::from_utf8_lossy(val).trim().to_string();
            }
            12 => {
                // Board name
                info.board = String::from_utf8_lossy(val).trim().to_string();
            }
            16 => {
                // Interface name
                info.interface = String::from_utf8_lossy(val).trim().to_string();
            }
            17 if val.len() == 4 => {
                // IPv4 address TLV
                let ip = Ipv4Addr::new(val[0], val[1], val[2], val[3]);
                if !ip.is_unspecified() {
                    info.ip = ip.to_string();
                }
            }
            _ => {}
        }
    }

    if !parsed_tlv || (info.mac.is_empty() && info.version.is_empty() && info.board.is_empty()) {
        return None;
    }

    Some(info)
}

async fn send_probes(sockets: &[(Arc<UdpSocket>, Vec<Ipv4Addr>)]) -> (usize, Option<String>) {
    let mut sent_ok = 0usize;
    let mut last_err: Option<String> = None;
    for (sock, targets) in sockets {
        for bcast in targets {
            let dst = SocketAddr::V4(SocketAddrV4::new(*bcast, MNDP_PORT));
            match sock.send_to(&PROBE_CLASSIC, dst).await {
                Ok(_) => sent_ok += 1,
                Err(e) => last_err = Some(e.to_string()),
            }
            match sock.send_to(&PROBE_WINBOX4, dst).await {
                Ok(_) => sent_ok += 1,
                Err(e) => last_err = Some(e.to_string()),
            }
        }
    }
    (sent_ok, last_err)
}

/// Broadcast MNDP discovery probes on UDP 5678 across all active LAN interfaces
/// and collect responding MikroTik devices. Calls `on_found` live as each device appears.
pub async fn discover_neighbors_with_callback<F>(
    timeout_ms: u64,
    mut on_found: F,
) -> Result<Vec<Neighbor>, String>
where
    F: FnMut(&Neighbor),
{
    let lan_ifaces = get_lan_interfaces();

    // Primary listener socket on 0.0.0.0:5678 (receives broadcasts sent to port 5678)
    let primary = create_udp_socket(Ipv4Addr::UNSPECIFIED, MNDP_PORT)
        .or_else(|_| create_udp_socket(Ipv4Addr::UNSPECIFIED, 0))?;
    let primary = Arc::new(primary);

    let mut all_broadcasts: Vec<Ipv4Addr> = vec![Ipv4Addr::BROADCAST];
    for iface in &lan_ifaces {
        if !all_broadcasts.contains(&iface.broadcast) {
            all_broadcasts.push(iface.broadcast);
        }
    }

    // Build socket list: primary 0.0.0.0:5678 + per-interface bound sockets
    // (critical on macOS/Windows with VPNs so broadcasts leave every real LAN/Wi-Fi NIC)
    let mut sockets: Vec<(Arc<UdpSocket>, Vec<Ipv4Addr>)> =
        vec![(Arc::clone(&primary), all_broadcasts)];

    for iface in &lan_ifaces {
        if let Ok(if_sock) = create_udp_socket(iface.ip, 0) {
            sockets.push((
                Arc::new(if_sock),
                vec![iface.broadcast, Ipv4Addr::BROADCAST],
            ));
        }
    }

    let (tx, mut rx) = mpsc::channel::<Neighbor>(64);
    let mut listener_handles = Vec::with_capacity(sockets.len());

    // Spawn lightweight receiver task per socket
    for (sock, _) in &sockets {
        let sock_clone = Arc::clone(sock);
        let tx_clone = tx.clone();
        listener_handles.push(tokio::spawn(async move {
            let mut buf = vec![0u8; 2048];
            while let Ok((len, src)) = sock_clone.recv_from(&mut buf).await {
                if let Some(neighbor) = parse_mndp_packet(&buf[..len], src.ip()) {
                    if tx_clone.send(neighbor).await.is_err() {
                        break;
                    }
                }
            }
        }));
    }
    drop(tx);

    // Send probes multiple times during the scan window because RouterOS adds random 0..3s jitter
    let (mut total_sent, mut last_send_err) = send_probes(&sockets).await;

    let total_ms = timeout_ms.max(2500);
    let start = Instant::now();
    let deadline = start + Duration::from_millis(total_ms);
    let probe_2_at = start + Duration::from_millis(700);
    let probe_3_at = start + Duration::from_millis(1600);
    let mut sent_2 = false;
    let mut sent_3 = false;

    let mut found: HashMap<String, Neighbor> = HashMap::new();

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }

        if !sent_2 && now >= probe_2_at {
            sent_2 = true;
            let (s, e) = send_probes(&sockets).await;
            total_sent += s;
            if e.is_some() {
                last_send_err = e;
            }
        } else if !sent_3 && now >= probe_3_at {
            sent_3 = true;
            let (s, e) = send_probes(&sockets).await;
            total_sent += s;
            if e.is_some() {
                last_send_err = e;
            }
        }

        let remaining = deadline.saturating_duration_since(now);
        let wait_step = remaining.min(Duration::from_millis(180));

        tokio::select! {
            maybe_neighbor = rx.recv() => {
                match maybe_neighbor {
                    Some(neighbor) => {
                        let key = if !neighbor.mac.is_empty() {
                            neighbor.mac.clone()
                        } else {
                            neighbor.ip.clone()
                        };
                        let is_new_or_better = match found.get(&key) {
                            None => true,
                            Some(existing) => {
                                (existing.ip == "0.0.0.0" && neighbor.ip != "0.0.0.0")
                                    || (existing.board.is_empty() && !neighbor.board.is_empty())
                                    || (existing.version.is_empty() && !neighbor.version.is_empty())
                            }
                        };
                        if is_new_or_better {
                            on_found(&neighbor);
                            found.insert(key, neighbor);
                        }
                    }
                    None => break,
                }
            }
            _ = sleep(wait_step) => {}
        }
    }

    for handle in listener_handles {
        handle.abort();
    }

    let mut list: Vec<Neighbor> = found.into_values().collect();
    list.sort_by(|a, b| a.identity.cmp(&b.identity).then_with(|| a.ip.cmp(&b.ip)));

    if list.is_empty() && total_sent == 0 {
        if let Some(err) = last_send_err {
            return Err(format!(
                "Akses broadcast jaringan lokal diblokir OS ({err}). Di macOS, aktifkan izin di System Settings → Privacy & Security → Local Network lalu buka ulang aplikasi."
            ));
        }
    }

    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mndp_tlv_packet() {
        let mut pkt = vec![0x00, 0x00, 0x00, 0x01];
        // Type 1: MAC
        pkt.extend_from_slice(&[0x00, 0x01, 0x00, 0x06, 0xAA, 0xBB, 0xCC, 0x11, 0x22, 0x33]);
        // Type 5: Identity "MikroTik-Lab"
        let id = b"MikroTik-Lab";
        pkt.extend_from_slice(&[0x00, 0x05, 0x00, id.len() as u8]);
        pkt.extend_from_slice(id);
        // Type 7: Version "6.48.6"
        let ver = b"6.48.6";
        pkt.extend_from_slice(&[0x00, 0x07, 0x00, ver.len() as u8]);
        pkt.extend_from_slice(ver);
        // Type 12: Board "hAP lite"
        let board = b"hAP lite";
        pkt.extend_from_slice(&[0x00, 0x0C, 0x00, board.len() as u8]);
        pkt.extend_from_slice(board);
        // Type 17: IPv4 192.168.88.1
        pkt.extend_from_slice(&[0x00, 0x11, 0x00, 0x04, 192, 168, 88, 1]);

        let parsed = parse_mndp_packet(&pkt, IpAddr::V4(Ipv4Addr::new(192, 168, 88, 99)))
            .expect("should parse valid MNDP packet");

        assert_eq!(parsed.mac, "AA:BB:CC:11:22:33");
        assert_eq!(parsed.identity, "MikroTik-Lab");
        assert_eq!(parsed.version, "6.48.6");
        assert_eq!(parsed.board, "hAP lite");
        assert_eq!(parsed.ip, "192.168.88.1");
    }

    #[tokio::test]
    #[ignore]
    async fn live_mndp_discovery_smoke_test() {
        let found = discover_neighbors_with_callback(3500, |n| {
            println!("LIVE FOUND: {} ({}) MAC={} Board={} ROS={}", n.identity, n.ip, n.mac, n.board, n.version);
        })
        .await
        .expect("MNDP scan should not error");
        println!("Total live neighbors found: {}", found.len());
    }
}
