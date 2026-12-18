# XenonShop

Storefront + order API + Discord sales bot in one Node app.

## Run it

1. Install Node 18.17 or newer.
2. `npm install`
3. Copy `.env.example` to `.env` and fill it in (see "Discord setup").
4. Put your real product files in `server/files/` (replace the placeholder zips):
   `locomotion.zip`, `protection.zip`, `optimization.zip`.
   File names and prices live in `server/products.json`. Change a price there and the site updates itself.
5. `npm start`, then open `http://localhost:3000`.

Without `DISCORD_TOKEN` the site and order API still run; only the bot is skipped.

## How a sale works

1. Customer checks out on the site and gets an order number (`XEN-ABC123`). The server recalculates the total from `products.json`, so prices can't be edited in the browser.
2. The bot announces the order in your orders channel.
3. Customer joins your Discord and runs `/claim order:XEN-ABC123`. The bot checks their Discord username matches the one on the order, then opens a private ticket with them and staff.
4. Staff verify the gift card in the ticket and press **Mark paid**.
5. Staff press **Deliver**. The bot DMs the customer a download link (or posts it in the ticket if DMs are closed). The link works for 7 days and 5 downloads. Customers can also see it under **Track order** on the site.

Gift card codes are never typed into the website.

## Discord setup

1. https://discord.com/developers/applications → New Application → Bot → copy the token into `DISCORD_TOKEN`. Copy the Application ID into `DISCORD_CLIENT_ID`.
2. Invite the bot with the scopes `bot` and `applications.commands`, and permissions: Manage Channels, View Channels, Send Messages, Embed Links, Attach Files, Read Message History.
3. In Discord, enable Developer Mode, then copy IDs (right click → Copy ID) into `.env`:
   `DISCORD_GUILD_ID` (your server), `STAFF_ROLE_ID` (your staff role), `ORDERS_CHANNEL_ID` (staff-only channel for new orders), `TICKET_CATEGORY_ID` (optional category for tickets).
4. Start the app. Slash commands register on startup.

### Commands

| Command | Who | What |
|---|---|---|
| `/claim order` | customer | Links the order and opens a private ticket |
| `/myorders` | customer | Shows their order statuses |
| `/products` | anyone | Lists products and prices |
| `/order number` | staff | Shows one order |
| `/orders status` | staff | Lists orders by status |
| `/resend number` | staff | Sends download links again |

Buttons in each ticket: **Mark paid**, **Deliver**, **Cancel order** (staff only).

## Hosting notes

- Needs a host that can run Node 24/7 (a VPS, Railway, Render, Fly.io). Plain static hosting (GitHub Pages) shows the site, but checkout needs the server. If the API lives on another domain, set `window.XENON_API = "https://your-api"` in a script tag before the main script.
- Set `SITE_URL` to your real public address so download links are correct. Put the app behind HTTPS.
- Orders are saved in `data/orders.json`. Back that file up. Don't deploy it to a public folder.
- Add products: add an entry to `server/products.json` and to the `PRODUCTS` array near the bottom of `public/index.html`.
