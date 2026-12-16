# Fleet mode

Run one read-only PH-Intercept process for three independent Pi-hole v6 APIs.
One larger lead ship flies with two smaller wingmates on a shared starfield.
The first source is cyan, the second is amber and the third is violet. Red
targets are blocked queries. Green and blue contacts represent forwarded and
cached queries. The color beneath a contact identifies its source. Each ship
reacts to its own events and keeps its own counters even if a peer is offline.

Open **Settings** to select the lead ship and a model for each source. The
leader is marked with a star. Changing the formation never reassigns data.
Click a ship name in the bottom bar to go straight to its selector. Switch
**Client** on to see client names or addresses alongside events. You can
independently toggle **Domain**, **Friendlies**, auto-hide and the CRT filter,
or change backgrounds and sky regions. These preferences stay in your browser.
Client labels default to off unless already enabled in this browser.
The **Client** and **Domain** switches cannot override server privacy settings.

**Recent blocks** shows up to 20 blocked queries across all three feeds, newest
first. Each entry keeps its Pi-hole ID and local time in the browser's time
zone. Repeated queries for one domain remain separate events. The three
counters above the list come from the individual Pi-hole statistics APIs.
The panel starts collapsed on smaller screens. It keeps receiving updates
while collapsed, and remembers the panel preference separately for small and
large screens. Query details are never written to browser storage.

On connection or reconnection each reader requests the latest 50 blocked
queries, applies the usual privacy and exclusion rules, then sends up to 20
entries through the existing event stream. The browser merges them with new
events without replaying historical interceptions. If history is unavailable,
the live feed still works. A hidden tab disconnects and reconnects when visible.
Busy systems can exceed the 100-query live polling window, so use the Pi-hole
query log for a complete history.

**Flight speed** controls the formation's idle motion and the moving layers
in **Starfield** and **Nebula**. The default is **Cruise**. Choose **Slow**,
**Fast** or **Off** to adjust it. Flight speed leaves query timing unchanged.
Only a live blocked query triggers a shot from the corresponding ship.
The system's reduced-motion setting disables flight and moving contacts
while preserving the list and statistics.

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
Each ship uses `/api/pihole/<id>/stats` and `/api/pihole/<id>/events`.
`/api/cluster` lists individual results, returning HTTP 503 and a null entry for
an unavailable source. The UI polls each source independently. There are no
combined counters. Animation queues are bounded so this view is unsuitable
for query accounting. Escape closes the settings
dialog or returns to `RETURN_URL` when the dialog is closed. Fleet mode has no
write controls for Pi-hole.

Run the offline checks from the repository root with `python -m unittest discover
-s checks` and `node --test checks/fleet.test.js`.
