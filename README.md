# Macbook-Airplay-Always

A Tampermonkey userscript for Safari on Mac that puts an AirPlay button on any video, on any website, so you can send it to your TV.

Many sites hide Safari's AirPlay button, block AirPlay outright, or stream video in a way AirPlay can't send. On those sites the button either never appears or opens the picker and then nothing plays on the TV. This script works around all three.

> **Safari only.** Chrome, Firefox, Arc and other browsers have no AirPlay support for web video, and a userscript can't add it. In those browsers the button only shows a message explaining this. To get a page onto the TV from them, use Control Center → Screen Mirroring instead.

## Install

1. Install **Tampermonkey** for Safari from the Mac App Store.
2. In Safari, go to **Settings → Extensions**, turn Tampermonkey on, and allow it on **all websites**.
3. Open this link in Safari, and Tampermonkey will offer to install the script:

   ```
   https://raw.githubusercontent.com/NuisanceCS/Macbook-Airplay-Always/main/airplay-anywhere.user.js
   ```

   If it opens as plain text instead, open the Tampermonkey dashboard, click **+** to create a new script, paste in the contents of [`airplay-anywhere.user.js`](airplay-anywhere.user.js), and save.

## Using it

- **AirPlay button:** Move the mouse over a video and an AirPlay button appears in its top-right corner. It also works in fullscreen and inside players embedded from other sites. Click it, pick your TV, and you're done.
  - It comes and goes with the player's own controls: it fades in when they appear and fades out when they hide, and it stays up while the video is paused. On players where it can't find the controls, it does what most players do: it shows while the mouse moves over the video and hides when the mouse rests for a moment or leaves the video.
  - **Blue** means the video is playing on AirPlay right now. Click it again to switch devices or stop.
  - **Dimmed** means Safari hasn't found any AirPlay devices yet. You can still click it to try.
- **Option+A:** Sends the main video on the page (the one playing, or the biggest one) to AirPlay without hunting for the button. If the player sits in an embedded frame, click on the player first so the shortcut reaches it.
- **Sites that block AirPlay:** Some sites tell Safari to disable AirPlay for their videos. The script removes that automatically, so there's nothing to do.

## When AirPlay opens but nothing plays on the TV

This is the most common failure. Many sites play video through a browser feature called MediaSource (used by players built on libraries like hls.js), and AirPlay usually can't send that. The first time you AirPlay one of these videos, the script shows a reminder at the bottom of the page. You have two fixes:

### 1. Native HLS mode (per site)

Click the Tampermonkey icon in Safari's toolbar and choose **Turn on Native HLS mode for *site***. The page reloads, the site's player falls back to Safari's built-in video player, and AirPlay usually works properly from then on.

The setting is remembered for that site. Choose **Turn OFF Native HLS mode** from the same menu to undo it.

It's off by default because some sites, such as YouTube, need MediaSource and stop playing with this mode on. Only turn it on for sites where AirPlay doesn't work.

### 2. Open stream

If the script spots the video's stream address, an **Open stream ↗** button appears next to the AirPlay button. It opens the bare video in a new Safari tab, where Safari's own player always has a working AirPlay button.

## Limitations

- **Some streams still won't play.** With AirPlay, the TV downloads the video itself rather than receiving it from your Mac. If a site only lets your logged-in browser download the video, the TV gets turned away, and neither fix will help. Screen Mirroring still works in that case.
- **DRM-protected services** like Netflix are a separate case that this script can't change.
- **Native HLS mode needs to load before the site does.** If a site still doesn't switch over, reload the page once.

## Tip: ad blocking in Safari

AdGuard for Safari and uBlock Origin Lite (which now has a Safari version) block much more than the usual Safari blockers. Either one should keep sites working that break with weaker blockers.
