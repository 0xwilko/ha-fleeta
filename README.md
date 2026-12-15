# FLEETA (BlackVue) for Home Assistant

Brings your BlackVue cloud dashcam into Home Assistant using the official
[FLEETA Open API](https://developers.fleeta.io/). See where the car is on your
map, whether it is home or away, its speed, and get an alert in Home Assistant
when the camera records a parking bump or a harsh brake. It comes with its own
**FLEETA Car** dashboard card: a map with the car's route along the roads it
took (any day your FLEETA plan keeps, with **Trace** to replay it), its status,
speed (with a direction arrow while driving), last GPS fix, last trip, the places
it stopped at over the last 7 days, and the last camera event with the camera's
own picture.

[![Open this repository in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=0xwilko&repository=ha-fleeta&category=integration)
[![Add the FLEETA integration](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=fleeta)

<img src="docs/images/fleeta-card.png" alt="The FLEETA Car card" width="420">

*The FLEETA Car card, shown with example data and an illustrated picture. In Home Assistant the map is OpenStreetMap with your car's route, and the picture comes from your dashcam.*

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

A **FLEETA** account device also shows **API calls this month** and the current
**Update interval**, and has the **Guess roads when offline** switch (off until
you turn it on; see [The route on the map](#the-route-on-the-map)).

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

#### The route on the map

The route follows the roads the car took, using the dashcam's detailed GPS track
from FLEETA. The latest drive is red (or your route colour) and earlier drives
are paler shades of it, with small arrows showing which way the car went.

Under the map:

| Control | What it does |
|---|---|
| Date | Pick a day to look back at. It goes back as far as your FLEETA plan keeps the GPS track (30 days on Standard, 90 on Pro, 120 on Enterprise), or as far as your Home Assistant history if that is longer |
| Hours | **Off**, 1 to 10, 12, 14, 16, 18, 20, 22 or 24 hours. Today shows that many hours up to now, but never before midnight. An earlier day shows that many hours up to the end of that day; pick 24 for the whole day. Your pick is kept on that phone or computer |
| **Trace** | A small car drives the route, over and over until you tap **Trace** again. It is green while moving, red while stopped and yellow where its position is guessed or unknown. Stops are hurried through, so a whole day plays in under a minute |
| Cog | The **FLEETA settings** screen (below) |

Where the camera was offline, or FLEETA only has the every-few-minutes positions,
there is a gap between two known points. With **Guess roads when offline** on, the
gap follows the most likely road; with it off, it is a straight line. Either way
the gap is dashed, so you can see it is estimated. The likeliest road is usually
the quickest, so now and then it is not the road actually taken.

#### FLEETA settings

The cog under the map opens the settings screen. Every setting has an **ⓘ** that
explains it.

| Setting | What it does |
|---|---|
| Map colours | Light, Colourful, Grey or Dark, or **Follow my theme** (Colourful or Dark with your Home Assistant theme) |
| Route colour | The latest drive's colour; earlier drives are paler shades of it |
| Hours shown | How much of the day the route shows when the card opens |
| Trace colours | The **Trace** car's colour while moving, while stopped, and where it is guessed or unknown |
| Guess roads when offline | Turns road guessing on or off. This one is for the whole of Home Assistant; it is the same switch as on the FLEETA account device |
| FLEETA account | How many days of GPS track your plan keeps, API calls used this month and how often the integration checks FLEETA |

The map, route and Trace settings are yours: saved in Home Assistant for your
user and the same on every device. Anyone who has not changed them sees the
card's own settings from the dashboard editor. **Use the card's settings** puts
yours back to those.

#### Detail screens

Tap a tile for a detail screen. Each one scrolls, and you close it by swiping it
down, tapping outside it or tapping **X**:

| Tile | Detail screen |
|---|---|
| Status or Last GPS fix | How long the car has been parked or driving and where, a bar of today's parked and driving times, today's stops (named from your zones, with **7 days** for the Places stopped screen), and **Show on map** |
| Speed | The speed now, a speed graph for the last trip or the last 6 hours, top and average speed, trips today and speed events in the last 7 days |
| Last trip | Distance, start and end times, the route on the map, where it started and finished, driving time, time stopped on the way, average and top speed, and the last 7 days of trips. Tap a trip in the list to see that trip the same way |
| Last event | The dashcam's picture full size (pinch, double-tap or double-click to zoom), when and where it happened, which cameras recorded video, **Play video** (with **Front** and **Rear** buttons when both cameras recorded), **Save video**, **Save picture**, **FLEETA website** and the last 7 days of events. Tap an event in the list to see it and play its video |
| **Places stopped** button | Every place the car stopped at that day, newest first, with the time it got there, the time it left and how long it stayed. Pick **Today**, **Yesterday** or any of the last 7 days. Tap a place to open it in Google Maps |

Every detail screen has a **History** button for Home Assistant's own history view.
The detail screens use your Home Assistant history (7 days); only the Last trip
map asks FLEETA, for that trip's GPS track. FLEETA sends the speed every few
minutes, so the speed graph is an outline of the drive rather than every change.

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
| Hours of route shown | 24 hours | How much of the day the route shows when the card opens: **Off**, 1 to 10, 12, 14, 16, 18, 20, 22 or 24 hours. It never goes back past midnight |
| Map colours | Light | Light, Colourful, Grey, Dark, or **Follow my theme** |
| Route colour | red | The latest drive's colour; earlier drives are paler shades of it |
| Trace: moving, Trace: stopped, Trace: guessed or unknown | green, red, yellow | The **Trace** car's colours |
| Show the day, hours, Trace and settings controls | on | The date, hours, **Trace** and settings controls under the map |
| Show the map | on | Turn off for a smaller card with just the tiles |
| Show the Footage, Places stopped and FLEETA app buttons | on | The **Footage** (Live, Recorded), **Places stopped** and **FLEETA app** buttons under the map. With them off, the Status screen's **7 days** still opens Places stopped |
| Your own stops page (optional) | none | Only if you keep your own dashboard page of stops: its address, for example `/dashboard-home/stops`. The Places stopped screen then has a **Your stops page** button |

Each person's own **FLEETA settings** (above) take priority over these for them.
Cards set up before 1.6.0 keep working: the old map styles are matched to the
nearest new map colours, and the old 3d and 7d route periods become 24 hours.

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
- Read-only: the integration never changes camera settings and never asks the
  camera to upload anything, so it does not use the camera's mobile data.
- Event video is only fetched when you tap **Play video** or an event in the list.
  Home Assistant asks FLEETA for that one camera's clip of that event, downloads it
  from FLEETA's short-lived signed link (the key is never sent with it, local or
  numeric addresses are refused, and only real MP4 clips are kept), and plays it to
  the card from its own address, which only works for a signed-in user. If ffmpeg
  is on the Home Assistant host (it normally is), the clip's sound is turned into
  AAC so every browser plays it, and a clip that arrived damaged from FLEETA is
  rebuilt from the frames in it; this all happens inside Home Assistant. The clip is
  kept in a temporary folder for 30 minutes after it was last played (at most 6
  clips), so playing it again does not ask FLEETA again. Each clip fetched counts
  once against your plan's monthly video allowance (FLEETA counts 6 MB a clip).
- It talks to `openapi.fleeta.io` and refuses redirects, so the key cannot be sent
  anywhere else. Event pictures are downloaded from the short-lived signed link
  FLEETA gives with each event; the key is never sent with that download, links
  to local or numeric addresses are refused, and only real JPEG, PNG or WebP
  pictures are kept. Home Assistant then serves the picture to your dashboards
  itself.
- The last trip is read once when a drive ends (and every few hours), and a
  picture only when a new event with video arrives, so these use very few of your
  monthly API calls.
- The route on the card uses the dashcam's GPS track from FLEETA, read only when
  a card shows the route. A finished trip's track is read once and remembered
  until Home Assistant restarts. Today's trips are checked again at most every
  10 minutes, and only after the car has moved. It stops asking FLEETA when 95%
  of the month's allowance is used; the route then uses Home Assistant's own history.
- Everything that comes back from FLEETA is checked before Home Assistant sees
  it. Text is cleaned and shortened, and numbers must be in a sensible range.
- The map pictures come through Home Assistant's own map service on Home
  Assistant 2026.11 and newer. On older versions they come straight from
  OpenStreetMap (`tile.openstreetmap.org`), which then sees which area is being
  looked at, as with Home Assistant's own map card.
- **Guess roads when offline** is off until you turn it on. When on, Home
  Assistant (not your phone) sends the two ends of each gap in the route, each gap
  once, to the free OpenStreetMap routing service run by FOSSGIS
  (`routing.openstreetmap.de`), at most one request a second, and pauses if the
  service asks it to slow down. FOSSGIS keeps a log
  of the requests. Nothing else about the car or you is sent. Turn it off and
  nothing is sent.
- Each person's **FLEETA settings** are saved in Home Assistant for that user.
- Apart from the map pictures, the FLEETA Car card only talks to your own Home
  Assistant. The one exception is
  the optional **Street and town** place setting: then the card sends the car's
  position to OpenStreetMap (`nominatim.openstreetmap.org`) to look up the street
  and town, at most once a minute, and remembers the answers on that device. In a
  zone such as Home it shows the zone name and looks nothing up. It is off by default.
  The **Live**, **Recorded**, **FLEETA app** and **FLEETA website** buttons only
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
| Part of the route is a straight dashed line | The camera was offline there. Turn on **Guess roads when offline** (card cog, or the FLEETA account device) to follow the likeliest road |
| An older day has only a rough route | That day is older than your FLEETA plan keeps the GPS track, so the route uses the positions Home Assistant saved |

To report a problem, open an [issue](https://github.com/0xwilko/ha-fleeta/issues)
and attach **Download diagnostics** from the integration's **⋮** menu.

## Removing it

**Settings** › **Devices & services** › **FLEETA (BlackVue)** › **⋮** › **Delete**.
Then revoke the API key in FLEETA under **Management** › **Open API** › **API keys**.

---

This is an unofficial community integration. It is not made or endorsed by
BlackVue or FLEETA (Pittasoft Co., Ltd.). BlackVue and FLEETA are trademarks
of their owners.
