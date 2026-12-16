# Fleet mode

Run one read-only PH-Intercept process for three independent Pi-hole v6 APIs.
Each ship has a fixed lane, a separate event stream and its own counters. The
first lane is cyan, the second is amber and the third is violet. Red targets
are blocked DNS queries. Green and blue contacts are forwarded and cached
queries. A disconnected source never borrows events or counters from a peer.

Use the image built from this branch. Leave `PH_FLEET` unset for the original
single- and two-player modes. For the fleet view set the following environment
variables and mount a read-only JSON secret at `/run/secrets/pihole-apps`.

```yaml
environment:
  PH_FLEET: "true"
  READ_ONLY: "true"
  PROVIDER: pihole
  PIHOLE_VERIFY_SSL: "true"
  PIHOLE_URL: https://one.example.org/api
  PIHOLE_SOURCES: >-
    {"rpi1":"https://one.example.org/api","rpi2":"https://two.example.org/api","rpi3":"https://three.example.org/api"}
```

The secret is an object keyed by `rpi1`, `rpi2`, and `rpi3`. Each value is the
corresponding application password. Use a secret manager, validate all three
TLS certificates, and protect the dashboard with an authenticating proxy.
Clients can see queried domains and client names unless you use the existing
`HIDE_DOMAIN` and `HIDE_CLIENT` controls. Disable response buffering for SSE.

The three IDs describe display positions, independent of hostnames or hardware.
Each lane uses `/api/pihole/<id>/stats` and `/api/pihole/<id>/events`.
`/api/cluster` lists individual results, returning HTTP 503 and a null entry for
an unavailable source. The UI polls each source independently. There are no
combined counters. Animation queues are bounded so this view is unsuitable
for query accounting. The screen uses the shared starfield and supports Escape
with `RETURN_URL`. Fleet mode has no game settings or write controls.

Run the offline checks from the repository root with `python -m unittest discover
-s checks` and `node --test checks/fleet.test.js`.
