# agentic-commerce

An AI sales agent for WhatsApp, built with Claude. A proof of concept for a talk on agentic commerce.

One TypeScript service: the WhatsApp webhook gets an instant 200, messages are processed in the background through a Claude tool loop, and every price, stock level and total comes only from tool results, never from the model.

The demo shop is a running gear store in Indonesia, so prices are in Rupiah (IDR).

## Running it

Requires Node.js 22.13 or later (it uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env   # add your ANTHROPIC_API_KEY
npm start
```

Open http://localhost:3000 for the web chat. The web chat is the main demo channel: the agent loop, tools and checkout flow are exactly the same as WhatsApp, only the channel differs. Leave every `WA_*` value in `.env` empty for this mode.

Use `npm run dev` for development (auto-restarts on file changes).

Short demo script:

1. `any running shoes under 500k?`
2. `do you have the black one in size 42?` then `add 1 to my cart`
3. `checkout`, enter a name, city and address, then tap **Confirm**
4. Open the payment link, tap **Pay now**, and the payment confirmation arrives in the chat
5. `can I talk to an admin` (the bot stops replying), then `reset`

## Connecting the WhatsApp Cloud API

The WhatsApp channel code is in place but hasn't been tested against a real number yet. Steps:

1. developers.facebook.com: create an app with the WhatsApp use case and connect it to a business portfolio.
2. WhatsApp > API Setup: note the **Phone number ID**, then add your demo phone number to the recipient list.
3. App settings > Basic: note the **App secret**.
4. Business Settings > System users: create a system user (admin), assign the app and WhatsApp account, then generate a token with the `whatsapp_business_messaging` and `whatsapp_business_management` permissions. Don't use the temporary token from the dashboard, as it expires quickly.
5. Fill in the `WA_*` values in `.env`. `WA_VERIFY_TOKEN` can be anything, as long as it matches what you enter in Meta.
6. Start a tunnel, e.g. `cloudflared tunnel --url http://localhost:3000`, then set `PUBLIC_BASE_URL` to the tunnel URL.
7. WhatsApp > Configuration: set the callback URL to `https://<tunnel>/webhook`, the verify token to match `.env`, then subscribe to the `messages` field.
8. Send a message from your demo phone to the test number.

## Structure

| Path | Contents |
| --- | --- |
| `src/channels/whatsapp.ts` | Webhook verification, signature check, dedupe, 200 ack, sending text and buttons |
| `src/channels/webchat.ts` | Local web chat channel |
| `src/core/handle.ts` | Gate order: reset, buttons, handover, slot capture, then Claude |
| `src/agent/loop.ts` | Claude tool loop (max 5 turns, logs every tool call) |
| `src/agent/tools.ts` | 9 tools with Zod schemas; the customer identity is injected by the server |
| `src/agent/prompt.ts` | Static system prompt (cached) plus dynamic session state |
| `src/catalog/` | `CatalogProvider` interface and a mock catalogue (IDR) in `data/products.json` |
| `src/orders.ts` | Cart, draft, idempotent confirmation, order status |
| `src/pay.ts` | Simulated payment page |
