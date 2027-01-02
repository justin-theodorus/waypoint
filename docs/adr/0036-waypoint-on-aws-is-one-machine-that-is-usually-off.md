# Waypoint on AWS is one machine that is usually off

The hosted version is for trying and measuring Waypoint for some hours, and has to cost little. So everything runs on one ARM machine with the same Docker Compose files as elsewhere: two sync servers, Postgres, Redis, Caddy with the board, Prometheus, Tempo and Grafana. `deploy/aws/compose.yaml` holds what AWS changes. A managed database, a load balancer or a cluster would cost more than the machine, also while nobody uses it. The price is that everybody is offline when the machine is, and that its disk has the only copy of the trips on a server. Replicas wait and sync again, as after any outage.

CloudFront gives a free address with HTTPS and passes WebSockets on. It reaches the machine through a VPC origin, with plain HTTP inside the network of AWS. The machine has a public IPv4 address, because it has to fetch packages and images and a NAT gateway costs more than its disk. Nothing answers there. The security group lets in only the one that CloudFront made for the origin, and the load generator. Every way in for us goes through Session Manager, which needs no open port.

CloudFront caches only `/assets/*`, whose names change with their content. It would also keep errors for 10 seconds, even of requests that it does not cache, so that is set to 0. Otherwise someone who has just signed in could get the answer from before.

A visitor's address decides how many sign-in codes they may ask for, and anyone can send an `X-Forwarded-For` of their own. CloudFront adds the real one at the end. Caddy takes only that last one, and only from CloudFront, and gives the servers nothing else. It does not skip addresses of CloudFront to look further left, as is usual for proxies. Someone could put a distribution of their own in front of our address and have it send what they like. Now all its visitors count as one. Requests through a VPC origin do not come from the interfaces that CloudFront has in our network, as one would expect, but from public addresses of CloudFront. AWS publishes them, and the machine reads the list at each deployment. If the list is out of date, many visitors share one limit, but still nobody can invent an address. The security group keeps the distributions of others away from the machine itself.

The machine stops itself. A timer inside it, which starts with each boot, shuts it down after 3 hours unless someone extends that. A schedule of AWS stops it every night at 04:00 in Singapore too, in case the timer fails. For a longer measurement both can be moved, but only on purpose and by at most 23 hours, and the next lease or start that ends before 04:00 puts the schedule back. A forgotten machine costs one day at most.

CloudFormation creates everything, in a network of its own, and deletes it again. It works with a role of its own, because it cannot use the short session that `aws login` gives an administrator. The script makes this role before the stack and deletes it last. It can make other roles, so whoever may hand it to CloudFormation can do about as much as an administrator. Only administrators should have that right in the account. For the same reason the script uses sessions of Session Manager for commands on the machine, and not Run Command.

The password of Postgres and the access to the mail server are encrypted parameters in Parameter Store, which the machine reads with its own role. So they appear in no template, no output and no history of commands. They go through pipes, because others can read the arguments of a command.

Docker Compose has one health check for a container where Kubernetes has two (ADR 0029). Caddy asks each server for `/healthz` and sends nobody to one that cannot serve trips. The health check in the container asks `/livez` and ends a server that only a new start can help.

Images are built on the machine, from a commit that is on GitHub. That needs no registry and no credentials. It takes some minutes, and a commit that nobody has pushed cannot be deployed.

## Consequences

The load generator is a second machine in the same network, which exists only while something is measured. It goes straight to Caddy, so CloudFront and the internet are not in the numbers. It also reaches Postgres, because the load test makes its users there and then looks for what was stored. Caddy does not believe it about addresses.

CloudFront makes a security group and a role of the account by itself. The stack can name the group only once it exists, so the template is applied twice. When the stack is deleted, the rule for it goes first, or CloudFront could not delete its group.

An update of the template never changes the image of the machine, because that would replace its disk. To get a newer one, remove everything and create it again. Trips are not backed up, so that loses them.

SES sends only to addresses that were verified, until AWS lifts that on request. This is enough for a few known people. Another mail server takes its place without a new deployment.
