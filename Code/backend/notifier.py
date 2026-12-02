import os
import threading
import urllib.request

NTFY_SERVER = os.environ.get("NTFY_SERVER", "https://ntfy.sh")
NTFY_TOPIC = os.environ.get("NTFY_TOPIC", "")


def send(title, message, priority="high", tags="warning"):
    """Fire-and-forget push via ntfy. Never blocks or crashes the app."""
    if not NTFY_TOPIC:
        return

    def _post():
        try:
            req = urllib.request.Request(
                f"{NTFY_SERVER}/{NTFY_TOPIC}",
                data=message.encode("utf-8"),
                headers={"Title": title, "Priority": priority, "Tags": tags},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=5).close()
        except Exception as exc:
            print(f"[ntfy] failed: {exc}")

    threading.Thread(target=_post, daemon=True).start()