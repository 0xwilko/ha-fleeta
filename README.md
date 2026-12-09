# FLEETA (BlackVue) for Home Assistant

Brings your BlackVue cloud dashcam into Home Assistant using the official
[FLEETA Open API](https://developers.fleeta.io/). See where the car is on your
map, whether it is home or away, its speed, and get an alert in Home Assistant
when the camera records a parking bump or a harsh brake. It comes with its own
**FLEETA Car** dashboard card: a map with the car's route, its status, speed
(with a direction arrow while driving), last GPS fix, last trip, the places it
stopped at over the last 7 days, and the last camera event with the camera's own
picture.

[![Open this repository in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=0xwilko&repository=ha-fleeta&category=integration)
[![Add the FLEETA integration](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=fleeta)

<img src="docs/images/fleeta-card.png" alt="The FLEETA Car card" width="420">

*The FLEETA Car card, shown with example data and an illustrated picture. In Home Assistant the map is your own Home Assistant map and the picture comes from your dashcam.*

![FLEETA in Home Assistant](docs/images/integration-page.png)

## What you get

For each dashcam on your FLEETA account:

| Entity | What it shows |
|---|---|
| Device tracker | Where the vehicle is on the map, and Home / Away from your zones |
| Speed | Last reported speed (mph by default) |
| Status | Driving, Parked or Offline |
| Last GPS fix | When the position was last updated |
| Last trip | How far the last finished trip went (miles by default), with its start and end times and how long it took |
| Last event picture | The camera's still picture of the latest event that has video |
| Dashcam event | Fires on parking impacts, driving impacts, harsh braking and other camera events |
| Cloud connection | Whether the camera is connected to the FLEETA cloud |
| Battery | Battery pack level (only if a BlackVue battery pack is fitted) |

A **FLEETA** account device also shows **API calls this month** and the current **Update interval**.

![The vehicle in Home Assistant](docs/images/device-page.png)

## Before you start

You need:

- A BlackVue dashcam connected to the FLEETA cloud, on a FLEETA subscription that includes Open API access.
- Home Assistant 2025.6 or newer. On 2026.11 and newer the Marketplace (which used to be HACS) is built in.

## Step 1: Get your FLEETA API key

1. Sign in to the FLEETA web viewer at [app.fleeta.io](https://app.fleeta.io/).
2. Click **Management**, then **Open API**.
3. Click the **API keys** tab and issue a new key.
4. Copy the key. It starts with `flt_live_`.

![Where to find the API key in FLEETA](docs/images/fleeta-open-api.png)

Keep the key private, like a password. You only paste it into Home Assistant.

## Step 2: Install the integration

FLEETA (BlackVue) is in the default Marketplace (HACS) list, so you can find it by searching:

1. In Home Assistant go to **Settings** › **Marketplace** (on older versions: open **HACS**).
2. Search for **FLEETA** and open **FLEETA (BlackVue)**.
3. Click **Download**, then **Download** again.
4. Restart Home Assistant: **Settings** › **⋮** › **Restart Home Assistant**.

Or tap the **Open this repository in HACS** button above, click **Download**, then restart Home Assistant.

If it doesn't show up when you search (a newly listed integration can take a few hours to appear), add it as a custom repository instead:

1. In **Settings** › **Marketplace** (or **HACS**), click the three dots **⋮** in the top right, then **Custom repositories**.
2. In **Repository** paste `https://github.com/0xwilko/ha-fleeta`.
3. Set **Type** to **Integration** and click **Add**.
4. Close the box, then follow steps 2 to 4 above.

## Step 3: Add your dashcam

Quickest: tap the **Add the FLEETA integration** button above and paste your API key.

Or by hand:

1. Go to **Settings** › **Devices & services**.
2. Click **Add integration** and search for **FLEETA**.
3. Click **FLEETA (BlackVue)**.
4. Paste your API key and click **Submit**.
5. Pick an area if you want one, then click **Finish**.

![Adding the integration](docs/images/add-integration.png)

Your dashcam appears as a device named the same as in the FLEETA app.

## Step 4: Use it

### The FLEETA Car card

The card comes with the integration. There is nothing else to download and no
dashboard resource to add.

1. Open a dashboard, click the pencil (**Edit dashboard**), then **Add card**.
2. Search for **FLEETA Car** and pick it. It finds your car by itself.
3. Click **Save**.

It shows the car's name, whether it is parked or driving and where it is, an
Online or Offline badge, a live map with the car's route, **Footage**,
**Places stopped** and **FLEETA app** buttons, and tiles for **Status**, **Speed**, **Last GPS fix**,
**Last trip** and **Last event**. While the car is driving, the speed tile shows an
arrow pointing the way it is heading.

Tap a tile for a detail screen. Each one scrolls, and you close it by swiping it
down, tapping outside it or tapping **X**:

| Tile | Detail screen |
|---|---|
| Status or Last GPS fix | How long the car has been parked or driving and where, a bar of today's parked and driving times, today's stops (named from your zones, with **7 days** for the Places stopped screen), and **Show on map** |
| Speed | The speed now, a speed graph for the last trip or the last 6 hours, top and average speed, trips today and speed events in the last 7 days |
| Last trip | Distance, start and end times, the route on the map, where it started and finished, driving time, time stopped on the way, average and top speed, and the last 7 days of trips |
| Last event | The dashcam's picture full size (pinch, double-tap or double-click to zoom), when and where it happened, which cameras recorded video, **Watch in FLEETA**, **Save picture** and the last 7 days of events |
| **Places stopped** button | Every place the car stopped at that day, newest first, with the time it got there, the time it left and how long it stayed. Pick **Today**, **Yesterday** or any of the last 7 days. Tap a place to open it in Google Maps |

Every detail screen has a **History** button for Home Assistant's own history view.
The detail screens use your Home Assistant history (7 days), so nothing extra is
asked of FLEETA. FLEETA sends the speed every few minutes, so the speed graph is an
outline of the drive rather than every change.

**Live** and **Recorded** open the FLEETA website, where you watch the camera and
its recordings. **FLEETA app** opens the FLEETA app's page in the App Store on an
iPhone or iPad and Google Play on Android (the FLEETA website on a computer).
**Places stopped** works out the stops by itself from your Home Assistant history,
so there is nothing to set up. Places are named from your zones, so adding a zone
for somewhere the car often goes (Settings › Areas, labels & zones › Zones) names
it there from then on, earlier days included. A stop elsewhere shows as
**Unnamed stop**. FLEETA sends the position and speed every few minutes, so a stop
of only a minute or two may not show, except in a small zone (200 m or less) such
as a school or a shop.

| Option | Default | What it does |
|---|---|---|
| Car | first FLEETA car | Which dashcam to show |
| Name | the car's name | A different name for the card |
| Place shown under the name | Zone | **Zone** shows Home, Work or Away from your zones. **Street and town** shows, for example, "Westminster, London" (see Privacy) |
| Route trail | 24 hours | Hours of route drawn when the card opens. 0 for none |
| Light or dark map | Light | Light, Dark, or follow your theme |
| Map style | Default | Home Assistant's own map styles: Default, Colourful, Natural, Muted, Grey, Toner (black and white) or Neon (dark). Needs Home Assistant 2026.11 or newer; Neon needs 2026.12 |
| Route colour | Home Assistant's colour | Pick any colour for the route and the car marker |
| Show route trail buttons on the card | on | **Off**, **1h**, **6h**, **12h**, **24h**, **3d** and **7d** buttons under the map change how much route is shown. The period you pick is kept on that phone or computer until you change the card's Route trail setting |
| Show the map | on | Turn off for a smaller card with just the tiles |
| Show the Footage, Places stopped and FLEETA app buttons | on | The **Footage** (Live, Recorded), **Places stopped** and **FLEETA app** buttons under the map. With them off, the Status screen's **7 days** still opens Places stopped |
| Your own stops page (optional) | none | Only if you keep your own dashboard page of stops: its address, for example `/dashboard-home/stops`. The Places stopped screen then has a **Your stops page** button |

In YAML the card is simply:

```yaml
type: custom:fleeta-card
```

You can also use Home Assistant's own **Map** card with the dashcam's device
tracker (for example `device_tracker.my_car`).

### Get a phone alert on a parking impact

**Settings** › **Automations & scenes** › **Create automation** › **Create new automation** ›
**⋮** › **Edit in YAML**, paste this, then change the two names marked below:

```yaml
alias: Dashcam parking impact alert
triggers:
  - trigger: state
    entity_id: event.my_car_dashcam_event  # change to your dashcam event entity
    not_to:
      - unavailable
      - unknown
conditions:
  - condition: state
    entity_id: event.my_car_dashcam_event  # same entity again
    attribute: event_type
    state: parking_impact
actions:
  - action: notify.mobile_app_my_phone  # change to your phone
    data:
      title: Dashcam
      message: The dashcam recorded a parking impact.
mode: single
```

Other event types you can use instead of `parking_impact` include
`driving_impact`, `harsh_braking`, `harsh_acceleration`, `sharp_turn` and `overspeed`.

## How often it updates

FLEETA gives each account a monthly allowance of API calls. The integration
reads your allowance from FLEETA and paces itself so it never runs out before
the month ends. It checks more often while the car is moving and less often
while it is parked. On a Pro allowance with one camera that is roughly every
5 minutes while driving and every 15 minutes while parked.

To slow it down further (for example if you also use FLEETA's AI assistant
connection), open the integration and click the cog:

![Update rate option](docs/images/options.png)

The setting can only slow updates down. It can never make them use more than
your allowance.

## Privacy and security

- Your API key is stored only in Home Assistant. It is never written to the log.
- Read-only: the integration never changes camera settings and never requests
  video, so it does not use your video allowance or the camera's mobile data.
- It talks to `openapi.fleeta.io` and refuses redirects, so the key cannot be sent
  anywhere else. Event pictures are downloaded from the short-lived signed link
  FLEETA gives with each event; the key is never sent with that download, links
  to local or numeric addresses are refused, and only real JPEG, PNG or WebP
  pictures are kept. Home Assistant then serves the picture to your dashboards
  itself.
- The last trip is read once when a drive ends (and every few hours), and a
  picture only when a new event with video arrives, so these use very few of your
  monthly API calls.
- Everything that comes back from FLEETA is checked before Home Assistant sees
  it. Text is cleaned and shortened, and numbers must be in a sensible range.
- The FLEETA Car card only talks to your own Home Assistant. The one exception is
  the optional **Street and town** place setting: then the card sends the car's
  position to OpenStreetMap (`nominatim.openstreetmap.org`) to look up the street
  and town, at most once a minute, and remembers the answers on that device. In a
  zone such as Home it shows the zone name and looks nothing up. It is off by default.
  The **Live**, **Recorded**, **FLEETA app** and **Watch in FLEETA** buttons only
  open the FLEETA website or app store page when you tap them; nothing is sent with them.
  Tapping a place on the **Places stopped** screen opens Google Maps at that position,
  so Google gets that one position; nothing is sent unless you tap a place.
- **Download diagnostics** removes the key, camera serial numbers, camera names
  and GPS positions, so it is safe to share when asking for help.

## Troubleshooting

| You see | What to do |
|---|---|
| "That doesn't look like a FLEETA API key" | Copy the whole key; it starts with `flt_` |
| "FLEETA rejected the API key" | The key was mistyped or revoked. Issue a new one in FLEETA |
| "This FLEETA plan doesn't include GPS access" | Your FLEETA plan has no Open API GPS access. Check your plan with FLEETA |
| "monthly API allowance is used up" | Updates resume on the 1st. Raise the update interval option to use fewer calls |
| Last GPS fix is hours old | Normal while the car is parked; FLEETA only sends a new position when it moves |
| Battery shows Unknown | FLEETA reports a battery pack but no level. It fills in if FLEETA sends one |

To report a problem, open an [issue](https://github.com/0xwilko/ha-fleeta/issues)
and attach **Download diagnostics** from the integration's **⋮** menu.

## Removing it

**Settings** › **Devices & services** › **FLEETA (BlackVue)** › **⋮** › **Delete**.
Then revoke the API key in FLEETA under **Management** › **Open API** › **API keys**.

---

This is an unofficial community integration. It is not made or endorsed by
BlackVue or FLEETA (Pittasoft Co., Ltd.). BlackVue and FLEETA are trademarks
of their owners.
