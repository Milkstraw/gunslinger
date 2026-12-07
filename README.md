# Quick Draw (web prototype)

A two-phone duel. Both players hold their phone at their side, a chime starts
the round, and when the bell rings they draw, put the red dot on each other
and tap to fire. The phones sync clocks, time each shot on their own clock,
find the body in the photo and score the hit.

## Files

- `index.html`, `style.css`: the page.
- `js/main.js`: screens, buttons, camera, sounds and the link, wired together.
- `js/game.js`: the duel itself (rounds, timing, fouls, results). No page code, so it's tested in Node.
- `js/rules.js`: points, who wins a round, best of 5.
- `js/sync.js`: clock sync math.
- `js/zones.js`: head, chest, gut, arm, forearm, thigh and shin zones from pose landmarks.
- `js/net.js`: the phone-to-phone link (PeerJS, or two tabs with `?local`).
- `js/audio.js`, `js/motion.js`, `js/camera.js`, `js/pose.js`: sound, holster detection, camera, body finding.
- `test/`: Node tests (`npm test`) and a two-page screen test (`node test/smoke.mjs`, needs `npm install jsdom`).

No build step. Libraries load from jsDelivr: PeerJS 1.5.5 and MediaPipe tasks-vision 1.2.3
(the pose model loads from Google's model storage).

## Run it

Phones only allow the camera and motion sensor on a secure (https) page, so it
has to be hosted. It's meant for the quickdraw-duel project on Netlify,
which publishes this repo's main branch as is (see `netlify.toml`) once the
repo is linked there. Any other static host works too.

To try it on one computer, serve the folder (`npx serve .`), open
`http://localhost:3000/?local` in two windows, start a duel in one and join
with its code in the other. There's no motion sensor on a computer, so rounds
start 2.5 seconds after Ready, and you fire with a click or the space bar.

## Known limits

- Firing is a tap anywhere on the screen. Phone browsers don't pass the volume
  buttons to web pages. Phase 2 wraps this in a Capacitor app with the
  volume-buttons plugin.
- The link uses PeerJS's free public matchmaking server and relays. Fine for a
  prototype, not for launch.
- If the pose model can't load, shots still count but score no zone points.
