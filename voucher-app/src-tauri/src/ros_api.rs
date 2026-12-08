use crate::models::RosRow;
use md5::{Digest, Md5};
use std::collections::HashMap;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const IO_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone)]
pub struct RouterCredentials {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub pass: String,
}

#[derive(Debug, Clone)]
pub struct RosCommandReply {
    pub rows: Vec<RosRow>,
    pub ret: Option<String>,
}

pub struct RouterOsClient {
    stream: TcpStream,
}

impl RouterOsClient {
    pub async fn connect(creds: &RouterCredentials) -> Result<Self, String> {
        let addr = format!("{}:{}", creds.host.trim(), creds.port);
        let stream = timeout(CONNECT_TIMEOUT, TcpStream::connect(&addr))
            .await
            .map_err(|_| format!("Koneksi ke {addr} timed out (pastikan IP benar & service API aktif)"))?
            .map_err(|e| format!("Gagal terhubung ke {addr}: {e}"))?;

        let _ = stream.set_nodelay(true);
        let mut client = Self { stream };
        client.login(&creds.user, &creds.pass).await?;
        Ok(client)
    }

    fn encode_length(len: usize, out: &mut Vec<u8>) {
        if len < 0x80 {
            out.push(len as u8);
        } else if len < 0x4000 {
            let v = (len as u16) | 0x8000;
            out.extend_from_slice(&v.to_be_bytes());
        } else if len < 0x20_0000 {
            let v = (len as u32) | 0xC0_0000;
            out.push(((v >> 16) & 0xFF) as u8);
            out.push(((v >> 8) & 0xFF) as u8);
            out.push((v & 0xFF) as u8);
        } else if len < 0x1000_0000 {
            let v = (len as u32) | 0xE000_0000;
            out.extend_from_slice(&v.to_be_bytes());
        } else {
            out.push(0xF0);
            out.extend_from_slice(&(len as u32).to_be_bytes());
        }
    }

    async fn write_sentence(&mut self, words: &[String]) -> Result<(), String> {
        let mut buf = Vec::with_capacity(128);
        for w in words {
            let bytes = w.as_bytes();
            Self::encode_length(bytes.len(), &mut buf);
            buf.extend_from_slice(bytes);
        }
        buf.push(0);

        timeout(IO_TIMEOUT, self.stream.write_all(&buf))
            .await
            .map_err(|_| "Timeout saat mengirim perintah ke MikroTik".to_string())?
            .map_err(|e| format!("Koneksi terputus saat kirim data: {e}"))?;

        Ok(())
    }

    async fn read_exact_u8(&mut self) -> Result<u8, String> {
        let mut b = [0u8; 1];
        timeout(IO_TIMEOUT, self.stream.read_exact(&mut b))
            .await
            .map_err(|_| "Timeout membaca respon dari MikroTik".to_string())?
            .map_err(|e| format!("Koneksi terputus saat membaca data: {e}"))?;
        Ok(b[0])
    }

    async fn read_length(&mut self) -> Result<usize, String> {
        let b1 = self.read_exact_u8().await? as usize;
        if (b1 & 0x80) == 0 {
            Ok(b1)
        } else if (b1 & 0xC0) == 0x80 {
            let b2 = self.read_exact_u8().await? as usize;
            Ok(((b1 & 0x3F) << 8) | b2)
        } else if (b1 & 0xE0) == 0xC0 {
            let b2 = self.read_exact_u8().await? as usize;
            let b3 = self.read_exact_u8().await? as usize;
            Ok(((b1 & 0x1F) << 16) | (b2 << 8) | b3)
        } else if (b1 & 0xF0) == 0xE0 {
            let b2 = self.read_exact_u8().await? as usize;
            let b3 = self.read_exact_u8().await? as usize;
            let b4 = self.read_exact_u8().await? as usize;
            Ok(((b1 & 0x0F) << 24) | (b2 << 16) | (b3 << 8) | b4)
        } else {
            let mut b = [0u8; 4];
            timeout(IO_TIMEOUT, self.stream.read_exact(&mut b))
                .await
                .map_err(|_| "Timeout membaca panjang kata".to_string())?
                .map_err(|e| format!("Gagal membaca panjang kata: {e}"))?;
            Ok(u32::from_be_bytes(b) as usize)
        }
    }

    async fn read_sentence(&mut self) -> Result<Vec<String>, String> {
        let mut words = Vec::new();
        loop {
            let len = self.read_length().await?;
            if len == 0 {
                return Ok(words);
            }
            if len > 4 * 1024 * 1024 {
                return Err(format!("Respon API tidak valid (word length terlalu besar: {len})"));
            }
            let mut data = vec![0u8; len];
            timeout(IO_TIMEOUT, self.stream.read_exact(&mut data))
                .await
                .map_err(|_| "Timeout membaca payload respon MikroTik".to_string())?
                .map_err(|e| format!("Koneksi terputus saat membaca payload: {e}"))?;
            words.push(String::from_utf8_lossy(&data).into_owned());
        }
    }

    async fn login(&mut self, user: &str, pass: &str) -> Result<(), String> {
        // RouterOS 6.43+ and v7 direct plaintext login
        let words = vec![
            "/login".to_string(),
            format!("=name={user}"),
            format!("=password={pass}"),
        ];
        self.write_sentence(&words).await?;

        let reply1 = self.read_sentence().await?;
        let tag = reply1.first().map(|s| s.as_str()).unwrap_or("");

        match tag {
            "!done" => {
                // Check for legacy pre-6.43 challenge token (=ret=...)
                if let Some(ret_word) = reply1.iter().find(|w| w.starts_with("=ret=")) {
                    let challenge_hex = &ret_word[5..];
                    let challenge_bytes = hex::decode(challenge_hex)
                        .map_err(|_| "Gagal decode challenge hex RouterOS".to_string())?;

                    let mut hasher = Md5::new();
                    hasher.update([0u8]);
                    hasher.update(pass.as_bytes());
                    hasher.update(&challenge_bytes);
                    let digest = hex::encode(hasher.finalize());

                    let words2 = vec![
                        "/login".to_string(),
                        format!("=name={user}"),
                        format!("=response=00{digest}"),
                    ];
                    self.write_sentence(&words2).await?;
                    let reply2 = self.read_sentence().await?;
                    let tag2 = reply2.first().map(|s| s.as_str()).unwrap_or("");
                    if tag2 == "!done" {
                        return Ok(());
                    }
                    return Err(Self::extract_trap_message(&reply2, "Login gagal (challenge-response ditolak)"));
                }
                Ok(())
            }
            "!trap" => {
                // In case very old RouterOS rejects =password= on first step, try bare /login challenge
                let trap_msg = Self::extract_trap_message(&reply1, "Username atau password salah");
                if trap_msg.to_lowercase().contains("cannot log in") || trap_msg.to_lowercase().contains("invalid") {
                    return Err(format!("Login ditolak MikroTik: {trap_msg}"));
                }
                Err(format!("Login gagal: {trap_msg}"))
            }
            "!fatal" => Err(Self::extract_trap_message(&reply1, "Router menutup koneksi")),
            _ => Err(format!("Respon login tidak dikenali dari MikroTik: {reply1:?}")),
        }
    }

    fn extract_trap_message(sentence: &[String], fallback: &str) -> String {
        sentence
            .iter()
            .find_map(|w| w.strip_prefix("=message="))
            .map(|s| s.to_string())
            .unwrap_or_else(|| fallback.to_string())
    }

    pub async fn command(
        &mut self,
        cmd: &str,
        params: &[(&str, &str)],
    ) -> Result<RosCommandReply, String> {
        let mut words = Vec::with_capacity(1 + params.len());
        words.push(cmd.to_string());
        for (k, v) in params {
            words.push(format!("={k}={v}"));
        }

        self.write_sentence(&words).await?;

        let mut rows: Vec<RosRow> = Vec::new();
        let mut ret: Option<String> = None;
        let mut trap_error: Option<String> = None;

        loop {
            let sentence = self.read_sentence().await?;
            let Some(tag) = sentence.first().map(|s| s.as_str()) else {
                break;
            };

            match tag {
                "!re" => {
                    let mut row: RosRow = HashMap::new();
                    for w in sentence.iter().skip(1) {
                        if let Some(rest) = w.strip_prefix('=') {
                            if let Some(eq_idx) = rest.find('=') {
                                let k = &rest[..eq_idx];
                                let v = &rest[eq_idx + 1..];
                                row.insert(k.to_string(), v.to_string());
                            }
                        }
                    }
                    rows.push(row);
                }
                "!done" => {
                    for w in sentence.iter().skip(1) {
                        if let Some(val) = w.strip_prefix("=ret=") {
                            ret = Some(val.to_string());
                        }
                    }
                    break;
                }
                "!trap" => {
                    trap_error = Some(Self::extract_trap_message(
                        &sentence,
                        "Perintah ditolak oleh RouterOS",
                    ));
                    // RouterOS always sends a trailing !done after !trap, continue loop to consume it
                }
                "!fatal" => {
                    return Err(Self::extract_trap_message(
                        &sentence,
                        "Fatal error dari RouterOS",
                    ));
                }
                _ => {}
            }
        }

        if let Some(err) = trap_error {
            return Err(err);
        }

        Ok(RosCommandReply { rows, ret })
    }
}

/// Persistent session wrapper that automatically reconnects once if TCP drops.
pub struct ActiveSession {
    pub creds: RouterCredentials,
    pub client: RouterOsClient,
}

impl ActiveSession {
    pub async fn connect(creds: RouterCredentials) -> Result<Self, String> {
        let client = RouterOsClient::connect(&creds).await?;
        Ok(Self { creds, client })
    }

    pub async fn command(
        &mut self,
        cmd: &str,
        params: &[(&str, &str)],
    ) -> Result<RosCommandReply, String> {
        match self.client.command(cmd, params).await {
            Ok(reply) => Ok(reply),
            Err(err) => {
                // Only auto-reconnect on transport/socket errors, not RouterOS !trap errors
                let is_transport = err.contains("terputus")
                    || err.contains("Timeout")
                    || err.contains("Fatal")
                    || err.contains("broken pipe")
                    || err.contains("eof");
                if is_transport {
                    self.client = RouterOsClient::connect(&self.creds).await?;
                    self.client.command(cmd, params).await
                } else {
                    Err(err)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_routeros_lengths_accurately() {
        let mut out = Vec::new();
        RouterOsClient::encode_length(0x10, &mut out);
        assert_eq!(out, vec![0x10]);

        out.clear();
        RouterOsClient::encode_length(0x123, &mut out);
        assert_eq!(out, vec![0x81, 0x23]);

        out.clear();
        RouterOsClient::encode_length(0x12345, &mut out);
        assert_eq!(out, vec![0xC1, 0x23, 0x45]);
    }
}
