use crate::models::Neighbor;
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::time::Duration;
use tokio::net::UdpSocket;
use tokio::time::{sleep, Instant};

const MNDP_PORT: u16 = 5678;

/// Compute all IPv4 broadcast targets from active non-loopback network interfaces.
fn get_broadcast_addresses() -> Vec<Ipv4Addr> {
    let mut set = HashSet::new();
    set.insert(Ipv4Addr::BROADCAST);

    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let if_addrs::IfAddr::V4(v4) = iface.addr {
                let ip = u32::from(v4.ip);
                let mask = u32::from(v4.netmask);
                let bcast = Ipv4Addr::from(ip | !mask);
                set.insert(bcast);
            }
        }
    }

    set.into_iter().collect()
}

fn create_mndp_socket() -> Result<UdpSocket, String> {
    let build_socket = |port: u16| -> Result<UdpSocket, String> {
        let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))
            .map_err(|e| format!("Gagal membuat UDP socket: {e}"))?;
        let _ = sock.set_reuse_address(true);
        #[cfg(unix)]
        let _ = sock.set_reuse_port(true);
        sock.set_broadcast(true)
            .map_err(|e| format!("Gagal mengaktifkan UDP broadcast: {e}"))?;
        sock.set_nonblocking(true)
            .map_err(|e| format!("Gagal set nonblocking: {e}"))?;

        let addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port);
        sock.bind(&addr.into())
            .map_err(|e| format!("Gagal bind UDP port {port}: {e}"))?;

        let std_sock: std::net::UdpSocket = sock.into();
        UdpSocket::from_std(std_sock).map_err(|e| format!("Gagal wrap Tokio UDP socket: {e}"))
    };

    // Prefer binding UDP 5678 to receive unsolicited + solicited MNDP packets,
    // fall back to ephemeral port if 5678 is unavailable.
    build_socket(MNDP_PORT).or_else(|_| build_socket(0))
}

fn parse_mndp_packet(data: &[u8], src_ip: IpAddr) -> Option<Neighbor> {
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

/// Broadcast MNDP discovery probes on UDP 5678 and collect responding MikroTik devices.
pub async fn discover_neighbors(timeout_ms: u64) -> Result<Vec<Neighbor>, String> {
    let socket = create_mndp_socket()?;
    let broadcasts = get_broadcast_addresses();
    let probe = [0u8; 4];

    // Send first probe immediately across all broadcast addresses
    for bcast in &broadcasts {
        let target = SocketAddr::V4(SocketAddrV4::new(*bcast, MNDP_PORT));
        let _ = socket.send_to(&probe, target).await;
    }

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(600));
    let second_probe_at = Instant::now() + Duration::from_millis(450);
    let mut sent_second = false;

    let mut found: HashMap<String, Neighbor> = HashMap::new();
    let mut buf = vec![0u8; 2048];

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }

        if !sent_second && now >= second_probe_at {
            sent_second = true;
            for bcast in &broadcasts {
                let target = SocketAddr::V4(SocketAddrV4::new(*bcast, MNDP_PORT));
                let _ = socket.send_to(&probe, target).await;
            }
        }

        let remaining = deadline.saturating_duration_since(now);
        let wait_step = remaining.min(Duration::from_millis(200));

        tokio::select! {
            recv_res = socket.recv_from(&mut buf) => {
                if let Ok((len, src)) = recv_res {
                    if let Some(neighbor) = parse_mndp_packet(&buf[..len], src.ip()) {
                        let key = if !neighbor.mac.is_empty() {
                            neighbor.mac.clone()
                        } else {
                            neighbor.ip.clone()
                        };
                        found.entry(key).and_modify(|existing| {
                            // Prefer non-empty IP or richer packet fields
                            if existing.ip == "0.0.0.0" && neighbor.ip != "0.0.0.0" {
                                existing.ip = neighbor.ip.clone();
                            }
                            if existing.board.is_empty() && !neighbor.board.is_empty() {
                                existing.board = neighbor.board.clone();
                            }
                            if existing.version.is_empty() && !neighbor.version.is_empty() {
                                existing.version = neighbor.version.clone();
                            }
                        }).or_insert(neighbor);
                    }
                }
            }
            _ = sleep(wait_step) => {}
        }
    }

    let mut list: Vec<Neighbor> = found.into_values().collect();
    list.sort_by(|a, b| a.identity.cmp(&b.identity).then_with(|| a.ip.cmp(&b.ip)));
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
}
