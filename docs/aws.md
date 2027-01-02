# Running Waypoint on AWS

One script, `deploy/aws/stack.sh`, puts Waypoint on a machine of its own behind a free `cloudfront.net` address, measures it from a second machine, and removes everything again. [ADR 0036](adr/0036-waypoint-on-aws-is-one-machine-that-is-usually-off.md) has the reasons.

```mermaid
flowchart LR
  visitor[Browser] -- HTTPS, WebSocket --> cloudfront[CloudFront]
  subgraph network[Network of Waypoint]
    subgraph machine[Machine]
      caddy[Caddy with the board] --> servers[Two sync servers] --> data[Postgres, Redis]
      monitoring[Prometheus, Tempo, Grafana]
    end
    load[Load generator, only while measuring]
  end
  cloudfront -- HTTP, VPC origin --> caddy
  load --> caddy
  load --> data
  you[Your computer] -- Session Manager --> machine
```

## Before you start

- An AWS account and a profile of the [AWS CLI 2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) that may create all this. Name it in `WAYPOINT_AWS_PROFILE` or `AWS_PROFILE`.
- The [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html), `jq`, `python3` and `openssl`.
- Room for 12 vCPUs of standard machines in the region ap-southeast-1, 8 for the servers and 4 for the load generator.

Everything has `waypoint` in its name and, where AWS takes tags, the tag `Project=waypoint`. The output of the script names the address and resources of your account, so do not paste it in public.

## What it costs

Prices in US dollars for ap-southeast-1, without tax, on 2 January 2027:

| What | While it runs, per hour | While it is stopped, per hour |
| --- | --- | --- |
| The machine, c8g.2xlarge, with its public address and 30 GB of disk | 0.376 | 0.004 |
| The load generator, c8g.xlarge, with its public address and 20 GB of disk | 0.191 | 0.003 |
| Both | **0.567** | 0.007 |

A month in which everything is stopped costs about 3 dollars for the disk of the machine, and nothing once everything is removed. CloudFront is free up to 1 TB and 10 million requests a month for the whole account. Each WebSocket is one request, but what goes through it counts as traffic. An email costs a hundredth of a cent. Session Manager, the schedule and the parameters cost nothing.

`WAYPOINT_MACHINE_TYPE=t4g.medium` in front of `deploy` takes a smaller machine for 0.05 dollars an hour, which is enough to try something but not to measure. Any ARM type works.

## Start it

```sh
deploy/aws/stack.sh deploy             # or a commit, branch or tag that is on GitHub
```

The first time takes about 20 minutes, mostly because of CloudFront. Later ones take a few, and everyone goes on offline while the servers are replaced. At the end it prints the address. Nobody can sign in before the next step.

## Send sign-in codes

A new account may send with SES only to verified addresses. Whoever should sign in has to agree first, by opening a link from AWS:

```sh
deploy/aws/stack.sh mail sender@example.com ada@example.com grace@example.com
```

The first address is the sender. Without arguments the script takes them from `deploy/aws/.env.mail`, one on each line, which Git ignores. SES writes to every address that it does not know yet. At the end the script lists who has opened the link (`SUCCESS`). Run it again for more addresses. Codes may land in the spam folder, because the sender's domain does not know about SES.

To use another mail server instead, for example Gmail with an app password, run `deploy/aws/stack.sh smtp`. It asks for the address of the server, `smtps://user:password@smtp.gmail.com:465`, which does not show while you type, and for the sender. Both commands need the machine to run. They build nothing, and only the servers start again.

## It stops by itself

The machines stop 3 hours after they started, and every night at 04:00 in Singapore in any case. The disk and the address stay.

```sh
deploy/aws/stack.sh status                      # the address, when everything stops, and what runs
deploy/aws/stack.sh lease 5h                    # stop 5 hours from now instead
deploy/aws/stack.sh lease 12h --past-daily-stop # also move the nightly stop, to 15 minutes after that
deploy/aws/stack.sh stop                        # stop now
deploy/aws/stack.sh start 5h                    # start again. The servers need about a minute
```

A lease is 23 hours at most, and the last one counts. If it ends after the next nightly stop, the script refuses it without `--past-daily-stop`. The nightly stop goes back to 04:00 with the next `lease` or `start` that ends before it. `deploy` always gives 3 hours, so after 01:00 in Singapore it needs the same option: `deploy main --past-daily-stop`.

If you start a machine in the console of AWS, it also stops after 3 hours.

## Look inside

```sh
deploy/aws/stack.sh connect   # Grafana at http://localhost:13000, Prometheus at http://localhost:19090
deploy/aws/stack.sh shell     # a root shell. There, `waypoint` lists its commands
```

Neither the dashboards nor the databases can be reached from the internet. On the machine, `waypoint compose logs server` shows the logs, and `waypoint compose exec server waypoint-server create-user ada@example.com` makes a session without an email.

## Measure it

```sh
deploy/aws/stack.sh load up 5h
deploy/aws/stack.sh settings WAYPOINT_CONNECTIONS_PER_SECOND=1000 WAYPOINT_TRACE_RATIO=0
deploy/aws/stack.sh load-test --short
deploy/aws/stack.sh settings
deploy/aws/stack.sh load down
```

`load up` creates the second machine with the commit that the servers run, and gives both the same lease. `load-test` runs [the load test](operating.md#measure-how-much-the-servers-can-take) there, against Caddy on the private address of the first machine, and takes the same arguments. The report goes to the standard output at the end. `settings` starts the servers again with these settings, and without arguments with the usual ones. `load down` deletes the second machine.

For numbers to rely on, leave out `--short` and add `--processes 3`, because by default the load generator uses only one of its four processors. [measurements.md](measurements.md) has the commands and results of our runs.

The users and trips of the test stay in the database. Remove and create everything again if you want them gone.

The [chaos tests](operating.md#break-the-servers) start a stack of their own, so they run on either machine without touching the one that is hosted. Use the second one, in `deploy/aws/stack.sh shell load`:

```sh
cd /opt/waypoint && uv run python -m server.chaos
```

## Remove it

```sh
deploy/aws/stack.sh remove --yes   # deletes everything, with all trips
deploy/aws/stack.sh left           # lists what is left, and fails if there is anything
```

Removing takes about 15 minutes, again because of CloudFront, and ends with the same list. It searches by tag and by name, in the region and among what AWS keeps for the whole world, and includes the security group and the role that CloudFront made by itself. AWS can list the tags of something for a while after it was deleted, so look again later if only lines with `tagged` are left. Addresses in SES are removed only if the script registered them.
