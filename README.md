# UNO Friends Edition (2–6 players)

A browser-based, real-time UNO-style card game. The frontend is static HTML/CSS/JavaScript hosted on Netlify. The authoritative Node.js + Express + Socket.IO backend runs on Render.

## Features

- Private rooms with six-character room codes
- 2–6 human players per room
- Host-controlled start button
- Seven cards dealt to each player
- Number, Skip, Reverse, Draw Two, Wild and Wild Draw Four cards
- Wild color selection
- Draw one card; if it is playable, play it or pass
- UNO call and catch-UNO penalty (2 cards)
- Server-side turn and card validation
- Reconnection to the same seat after a browser refresh or temporary disconnect
- Responsive desktop/mobile interface

## Requirements

- Node.js 18 or newer
- npm
- Git and a GitHub account
- Netlify and Render accounts

## Run locally

1. Open a terminal in the `backend` folder.
2. Install and start the server:

   ```bash
   npm install
   npm start
   ```

3. Open `frontend/config.js`. Its default URL is `http://localhost:3000`.
4. Open `frontend/index.html` in a local static server. Recommended:

   ```bash
   cd ../frontend
   npx serve .
   ```

5. Open the local URL printed by `serve`. Use two browser windows or devices to test multiplayer.

## Deploy backend to Render

1. Push this project to GitHub (instructions below).
2. In Render, choose **New → Web Service** and connect the repository.
3. Set **Root Directory** to `backend`.
4. Set **Build Command** to `npm install`.
5. Set **Start Command** to `npm start`.
6. Add environment variable `NODE_VERSION` = `20` (or use a current supported Node version).
7. Optional but recommended: set `CLIENT_ORIGIN` to your Netlify site URL, for example `https://your-uno-site.netlify.app`. During initial setup you can leave it unset; the server then allows all origins.
8. Deploy. Copy the Render service URL, such as `https://your-uno-server.onrender.com`.

## Deploy frontend to Netlify

1. Edit `frontend/config.js` and replace the local URL with your Render URL:

   ```js
   window.UNO_SERVER_URL = 'https://your-uno-server.onrender.com';
   ```

2. In Netlify, choose **Add new site → Import an existing project** and connect the GitHub repository.
3. Set **Base directory** to `frontend`.
4. Leave the build command blank.
5. Set **Publish directory** to `.`.
6. Deploy the site.
7. If you set `CLIENT_ORIGIN` on Render, update it to your final Netlify URL and redeploy/restart the backend.

## Push this project to GitHub

Create an empty GitHub repository, then run these commands from the project root:

```bash
git init
git add .
git commit -m "Initial UNO multiplayer game"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPOSITORY.git
git push -u origin main
```

Replace the remote URL with your actual GitHub repository URL.

## Important gameplay notes

- The backend is authoritative: clients cannot choose whose turn it is or submit cards they do not hold.
- A player who draws a playable card may play that card or pass. A non-playable drawn card ends the turn.
- Draw Two and Wild Draw Four make the next player draw the penalty cards and lose that turn. Stacking draw cards is not enabled.
- Reverse with two players behaves like Skip.
- Wild Draw Four is accepted whenever the player chooses to play it; the official hand-content challenge rule is not implemented.
- UNO can be caught while the player has one card and has not called UNO. The caught player draws two cards.
- If a player disconnects during a game, their seat remains reserved and they can reconnect from the same browser. Their turn does not auto-skip, so the room may need that player to reconnect.
- This is a playable UNO-inspired implementation, not a certified official UNO rules engine. Additions such as challenge rules, stacking variants, spectators, bot players, persistent rooms and production abuse protection can be added later.

## Project layout

```text
uno-multiplayer/
├── backend/
│   ├── package.json
│   └── server.js
├── frontend/
│   ├── app.js
│   ├── config.js
│   ├── index.html
│   └── style.css
├── .gitignore
└── README.md
```
