# A server is ready only with Postgres, and alive without it

On Kubernetes each server is asked two questions. `/healthz` says whether it can serve trips now, which needs Postgres. While it cannot, the proxy sends nobody there, but the connections that it has stay open. Redis is reported there and does not count (ADR 0017). `/livez` says whether only starting the server again would help. It fails when the background work, which keeps servers in step and compares with Postgres, has ended with an unexpected error. Uvicorn would then go on accepting connections that can do nothing.

One check for both would restart every server whenever Postgres is away. That brings nothing back, and it disconnects everyone at the same time.

A server that is asked to stop first waits for 5 seconds, in which it works as before. By then the proxy knows that it is leaving. Then it stops listening and closes its connections, and their replicas wait for a random time and reach another server (ADR 0026). Without the wait, some would come straight back to the server that is stopping. Operations that it is still storing may be stored without an acknowledgement. Their replicas send them again.

The proxy is the same Caddy as in Compose, with the same file. It asks the DNS every second which servers are ready, and tries another one if a server does not answer. A Service of Kubernetes alone would do the first, but not the second.

## Consequences

If Postgres is away for more than a few seconds, no server is ready, and new connections fail at the proxy instead of at a server. For a replica that is the same.

After a restart of Postgres, up to ten connections of each server are broken, and each fails whoever gets it next. Testing a connection before each use would prevent that, at the price of one more round trip each time. Instead, a health check that meets a broken one has all idle ones tested and replaced. Until then, which is about two seconds here, a request may still fail.

When Postgres moves to another address, nobody answers at the old one, and an attempt to connect there would last for more than two minutes. The servers give up after 5 seconds and try again. Between attempts they wait longer each time, so after an outage of 40 seconds it can take another 20 until they are ready.

In the chaos tests on Kubernetes, killing a pod means SIGKILL for its processes, and then deleting the pod, so that a new one starts at another address. Deleting alone would let the server stop in an orderly way, also when it is forced, and a crash does not. Kubernetes repairs what was killed at once, so the time that a fault is given is not the time that something was broken. Faults of the network stay with Compose, where Toxiproxy is in between.
