# Any server serves any trip

Trips are not routed to a particular sync server. Every server publishes accepted operations to Redis pub/sub, so members of one trip can be connected to different servers, and a dead server needs no handover. Redis pub/sub may drop messages, so it is treated only as a fast path: servers and clients regularly compare version vectors and fill gaps from Postgres.
