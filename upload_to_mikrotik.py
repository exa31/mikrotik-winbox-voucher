#!/usr/bin/env python3
"""
Helper script to upload the `hotspot-theme/` directory to a MikroTik router via FTP.

Usage:
  python3 upload_to_mikrotik.py --host 192.168.88.1 --user admin --password yourpass --target hotspot
  # Or for 16MB flash routers (e.g., hAP lite / hEX):
  python3 upload_to_mikrotik.py --host 192.168.88.1 --user admin --password yourpass --target flash/hotspot

Environment variables are also supported:
  ROUTER_IP, ROUTER_USER, ROUTER_PASS, ROUTER_FTP_PORT, ROUTER_HOTSPOT_DIR
"""
import argparse
import ftplib
import os
import sys


def parse_args():
    parser = argparse.ArgumentParser(description="Upload hotspot-theme to MikroTik via FTP")
    parser.add_argument("--host", default=os.environ.get("ROUTER_IP", "192.168.88.1"), help="MikroTik router IP")
    parser.add_argument("--port", type=int, default=int(os.environ.get("ROUTER_FTP_PORT", "21")), help="FTP port (default: 21)")
    parser.add_argument("--user", default=os.environ.get("ROUTER_USER", "admin"), help="RouterOS username")
    parser.add_argument("--password", default=os.environ.get("ROUTER_PASS", ""), help="RouterOS password")
    parser.add_argument(
        "--target",
        default=os.environ.get("ROUTER_HOTSPOT_DIR", "hotspot"),
        help="Remote hotspot directory on router (e.g. 'hotspot' or 'flash/hotspot')",
    )
    return parser.parse_args()


def upload_theme(host: str, port: int, user: str, password: str, remote_target: str) -> bool:
    local_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "hotspot-theme"))
    if not os.path.isdir(local_dir):
        print(f"Error: local directory not found: {local_dir}", file=sys.stderr)
        return False

    print(f"Connecting to FTP {host}:{port} as '{user}'...")
    ftp = ftplib.FTP()
    try:
        ftp.connect(host, port, timeout=10)
        ftp.login(user, password)
        print("FTP login succeeded.")
    except Exception as exc:
        print(f"FTP connection failed: {exc}", file=sys.stderr)
        return False

    def ensure_dir(path: str):
        cur = ""
        for part in path.strip("/").split("/"):
            cur += "/" + part
            try:
                ftp.mkd(cur)
            except Exception:
                pass

    ensure_dir(remote_target)

    uploaded = 0
    for root, _dirs, files in os.walk(local_dir):
        rel = os.path.relpath(root, local_dir)
        remote_dir = remote_target if rel == "." else f"{remote_target}/{rel.replace(os.sep, '/')}"
        ensure_dir(remote_dir)

        for fname in sorted(files):
            if fname.startswith(".") or fname == "preview.html":
                continue
            local_path = os.path.join(root, fname)
            remote_file = f"{remote_dir}/{fname}"
            print(f"  Uploading {fname} -> {remote_file}")
            with open(local_path, "rb") as fp:
                ftp.storbinary(f"STOR {remote_file}", fp)
            uploaded += 1

    ftp.quit()
    print(f"Done! Uploaded {uploaded} files to '{remote_target}'.")
    return True


if __name__ == "__main__":
    args = parse_args()
    ok = upload_theme(args.host, args.port, args.user, args.password, args.target)
    sys.exit(0 if ok else 1)
