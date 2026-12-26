"""`/api/v1/personal/{name}`: jede Funktion aus `operations.py` als eigene Route, beschrieben in der OpenAPI. Lesen ist
GET mit den Eingaben in der Adresse, Schreiben POST mit JSON."""

from typing import Annotated, Any

from fastapi import APIRouter, Body, Query, Request
from fastapi.responses import JSONResponse

from ..errors import Problem, RateLimited, problem_handler
from .operations import OPERATIONS, Operation, execute
from .principal import CurrentPersonal

router = APIRouter(prefix="/api/v1/personal", tags=["Zugriff für Programme"])


def _add(op: Operation) -> None:
    def endpoint(p: CurrentPersonal, data: Any) -> Any:
        return execute(op, p, data)

    endpoint.__annotations__["data"] = Annotated[op.input, Body() if op.writes else Query()]
    router.add_api_route(f"/{op.name}", endpoint, methods=["POST" if op.writes else "GET"],
                         name=op.name, operation_id=f"personal_{op.name}",
                         summary=op.text.de, response_model=op.output,
                         responses={401: {"description": "Key oder Token fehlt, ist abgelaufen oder widerrufen"},
                                    403: {"description": f"Recht `{op.right}` oder Modul fehlt"},
                                    429: {"description": "Zu viele Anfragen, mit Retry-After"}})


for _op in OPERATIONS.values():
    _add(_op)


async def rate_limited(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RateLimited) and isinstance(exc, Problem)
    r = await problem_handler(request, exc)
    r.headers["Retry-After"] = str(exc.retry_after)
    return r
