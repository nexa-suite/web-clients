"""Run the console consent journey on Docker Desktop with disposable certificates."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import signal
import socket
import stat
import subprocess
import tempfile
import time
from uuid import UUID

ROOT = Path(__file__).resolve().parents[2]
CONSOLE = ROOT / "apps/console"
BUILD = ROOT / "dist/apps/console/browser"


def private_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Expected a private fixture file owned by the current user.")
    return path.read_text()


def issue(directory, name, serial, usage, destination):
    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=directory, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    if name == "ca":
        openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                "-subj", "/CN=Nexa disposable operators", "-keyout", "ca.key",
                "-out", destination / "operator-ca.crt")
        return
    ext = directory / "extensions"
    ext.write_text("basicConstraints=CA:FALSE\nextendedKeyUsage=" + usage + "\n")
    csr = directory / f"{name}.csr"
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={name}",
            "-keyout", destination / f"{name}.key", "-out", csr)
    openssl("x509", "-req", "-days", "1", "-CA", "proxy/operator-ca.crt", "-CAkey", "ca.key",
            "-set_serial", "0x" + serial, "-in", csr, "-out", destination / f"{name}.crt",
            "-extfile", ext)


def configure(directory, operators, upstream):
    proxy = directory / "proxy"
    proxy.mkdir(mode=0o700)
    issue(directory, "ca", None, None, proxy)
    issue(directory, "server", "1003", "serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1", proxy)
    with (proxy / "operators.map").open("x") as identities, (proxy / "tokens.map").open("x") as tokens:
        for (name, serial), (operator, token) in zip(
                [("requester", "1001"), ("approver", "1002")], operators.items(), strict=True):
            if str(UUID(operator)) != operator or not re.fullmatch(r"[a-f0-9]{64}", token):
                raise ValueError("Invalid synthetic operator.")
            issue(directory, name, serial, "clientAuth", directory)
            identities.write(f'"CN=Nexa disposable operators|{serial}" {operator};\n')
            tokens.write(f'{operator} "{token}";\n')
    (proxy / "api-upstream.conf").write_text(f"proxy_pass http://{upstream};\n")
    return proxy


def wait_for(port, process=None):
    for _ in range(240):
        if process and process.poll() is not None:
            raise RuntimeError("Platform exited during startup.")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                return
        except OSError:
            time.sleep(0.25)
    raise TimeoutError(f"Local server unavailable on port {port}.")


def run(state, directory):
    if not (BUILD / "index.html").is_file():
        raise RuntimeError("Build the console first with npm run build:console.")
    fixture = state / "fixture.properties"
    match = re.search(r"^api-base-url=http://127\.0\.0\.1:([0-9]{1,5})$",
                      private_file(fixture).replace(r"\:", ":"), re.MULTILINE)
    if not match or not 0 < int(match[1]) <= 65535:
        raise ValueError("A loopback API fixture is required.")
    operators = json.loads(private_file(state / "operators.json"))
    image = re.search(r"^FROM (nginx:\S+@sha256:[0-9a-f]{64})$",
                      (CONSOLE / "Dockerfile").read_text(), re.MULTILINE)[1]
    lookup = subprocess.check_output(["docker", "run", "--pull=never", "--rm", "--entrypoint",
                                      "nslookup", image, "-type=A", "host.docker.internal"], text=True)
    host = ipaddress.IPv4Address(re.search(r"Name:\s*host\.docker\.internal\s+Address:\s*([0-9.]+)", lookup)[1])
    if not host.is_private:
        raise ValueError("Expected a private Docker Desktop host.")
    proxy = configure(directory, operators, f"{host}:{match[1]}")
    env = dict(os.environ, NEXA_WEB_DISPOSABLE_FIXTURE=str(fixture),
               NEXA_CONSOLE_TEST_CERT_DIR=str(directory),
               NEXA_DISPOSABLE_WEB_API_ORIGIN=f"http://127.0.0.1:{match[1]}",
               NG_CLI_ANALYTICS="false", CI="true")
    with socket.socket() as check:
        check.bind(("127.0.0.1", 8000))
    container = subprocess.check_output([
        "docker", "run", "--pull=never", "--rm", "-d", "-p", "127.0.0.1:8443:8443",
        "-v", f"{proxy}:/run/nexa-console:ro",
        "-v", f"{CONSOLE / 'nginx.conf'}:/etc/nginx/conf.d/default.conf:ro",
        "-v", f"{BUILD}:/usr/share/nginx/html:ro", image], text=True).strip()
    platform = None
    try:
        wait_for(8443)
        platform = subprocess.Popen([
            "npm", "run", "ng", "--", "serve", "platform", "--host", "127.0.0.1",
            "--port", "8000", "--proxy-config", "tooling/http/disposable-api-proxy.conf.cjs"],
            cwd=ROOT, env=env, start_new_session=True)
        wait_for(8000, platform)
        subprocess.run(["npm", "run", "test:e2e:console"], cwd=ROOT, env=env, check=True)
    finally:
        try:
            if platform and platform.poll() is None:
                os.killpg(platform.pid, signal.SIGTERM)
                platform.wait(timeout=15)
        finally:
            subprocess.run(["docker", "stop", container], stdout=subprocess.DEVNULL, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path, help="Private state directory from the local staging fixture")
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="nexa-console-") as temporary:
        run(args.state.resolve(), Path(temporary))
