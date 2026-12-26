"""Grenzen je Schlüssel im Speicher: Die API und das Push-Gateway laufen je als ein Prozess. Nach einem Neustart beginnt
das Fenster von vorn, das genügt gegen Dauerfeuer. Was länger zählen muss, steht in der Datenbank (`login_attempt`)."""

import threading
import time
from collections import defaultdict, deque
from collections.abc import Callable


class RateLimit:
    """Gleitendes Fenster je Schlüssel"""

    def __init__(self, limit: int, window: float, clock: Callable[[], float] = time.monotonic) -> None:
        self.limit, self.window, self.clock = limit, window, clock
        self.hits: dict[str, deque[float]] = defaultdict(deque)
        self.lock = threading.Lock()  # die Endpunkte der API laufen in mehreren Fäden

    def wait(self, key: str) -> float:
        """0 = erlaubt und gezählt, sonst Sekunden, bis wieder Platz ist"""
        with self.lock:
            now = self.clock()
            q = self.hits[key]
            while q and q[0] <= now - self.window:
                q.popleft()
            if len(q) >= self.limit:
                return q[0] + self.window - now
            q.append(now)
            if len(self.hits) > 50_000:  # Speicher begrenzen: abgelaufene Fenster wegwerfen
                for k in [k for k, v in self.hits.items() if not v or v[-1] <= now - self.window]:
                    del self.hits[k]
            return 0

    def allow(self, key: str) -> bool:
        return not self.wait(key)
