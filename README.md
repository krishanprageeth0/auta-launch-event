# AUTA — Official Store Launch Event Website

Standalone static launch ceremony microsite for **AUTA Clothing (`https://www.auta.lk`)**, ready to push to its own GitHub repository and deploy free on **Vercel**.

## Stage Features for Tomorrow's Launch Event
- **Live Countdown Timer** (`Days : Hours : Minutes : Seconds`) configurable right in the browser via **Event Setup** (or URL params `?time=2026-12-05T19:00&venue=Colombo&by=Chief%20Guest`).
- **Grand Launch Stage Button (`LAUNCH AUTA.LK` / `Space` key):** Triggers a dramatic full-screen **10 → 1** countdown + **IGNITION** flash + split curtains with Hollywood trailer SFX, cannons & fireworks, switching smoothly from sleek runway music into an upbeat post-launch celebration anthem when **`WWW.AUTA.LK IS LIVE`** reveals.
- **Audio Mute Toggle (`M` key) & Replay Ceremony (`R` key)** for smooth stage rehearsals before guests arrive.
- **Collection Showcase + 57 Back-Prints Runway Strip + Scannable QR Code** linking directly to `https://www.auta.lk`.

## Deploy Free to GitHub + Vercel (3 Steps)
1. Initialize and push the `auta-launch-event` folder to a new GitHub repository:
   ```bash
   cd auta-launch-event
   git init
   git add .
   git commit -m "AUTA Grand Launch Event website"
   git branch -M main
   git remote add origin https://github.com/<your-username>/auta-launch-event.git
   git push -u origin main
   ```
2. Open [vercel.com/new](https://vercel.com/new), import your `auta-launch-event` GitHub repository.
3. Leave Framework Preset as **Other** (no build step needed) and click **Deploy** — live in seconds!
