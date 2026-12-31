import ipaddress
from dataclasses import dataclass

from fastapi import HTTPException, Request, status
from redis.asyncio import Redis

# One home or phone usually gets a whole IPv6 network of this size.
IPV6_NETWORK_BITS = 64


@dataclass(frozen=True)
class RateLimit:
    name: str
    count: int
    window_seconds: int


async def spend(redis: Redis, limit: RateLimit, who: str) -> None:
    """Count one use of the limit, or refuse the request when none are left."""
    key = f"rate:{limit.name}:{who}"
    async with redis.pipeline(transaction=True) as pipeline:
        pipeline.incr(key)
        pipeline.expire(key, limit.window_seconds, nx=True)
        pipeline.ttl(key)
        used, _, seconds_left = await pipeline.execute()
    if used > limit.count:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many attempts. Try again later.",
            headers={"Retry-After": str(max(seconds_left, 1))},
        )


def client_address(request: Request) -> str:
    """Who to count a request against. Behind a proxy, uvicorn must be told to trust it."""
    host = request.client.host if request.client else ""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        return str(address.ipv4_mapped)
    if address.version == 4:
        return host
    return str(ipaddress.ip_network((address, IPV6_NETWORK_BITS), strict=False))
