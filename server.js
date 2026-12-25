require("dotenv").config();
const express = require("express");

const app = express();
app.use(express.json({ limit: "2mb" }));

const PORT = process.env.PORT || 3000;
const GRAPH_VERSION = process.env.GRAPH_VERSION || "v27.0";
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;

// Warn on startup if required env vars are missing (don't crash before /healthz)
for (const [k, v] of Object.entries({
  VERIFY_TOKEN,
  PHONE_NUMBER_ID,
  WHATSAPP_TOKEN,
})) {
  if (!v) console.error(`Missing required env var: ${k}`);
}

const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`;

// Simple in-memory guards (swap for Redis/DB if you scale to multiple instances)
const seenMessageIds = new Map(); // messageId -> timestamp
const userSessions = new Map(); // waId -> { step, data }

function isDuplicateMessage(id) {
  if (!id) return false;
  const now = Date.now();
  // Prune entries older than 10 minutes
  for (const [key, ts] of seenMessageIds.entries()) {
    if (now - ts > 10 * 60 * 1000) seenMessageIds.delete(key);
  }
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.set(id, now);
  return false;
}

// Helper: send any payload to WhatsApp Cloud API
async function sendWhatsAppMessage(payload) {
  if (!PHONE_NUMBER_ID || !WHATSAPP_TOKEN) {
    console.error("Cannot send message: PHONE_NUMBER_ID or WHATSAPP_TOKEN missing.");
    return null;
  }

  try {
    const res = await fetch(GRAPH_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const rawText = await res.text();
    let parsed = rawText;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {}

    if (!res.ok) {
      console.error("WhatsApp API error:", res.status, parsed);
      return null;
    }

    console.log("WhatsApp API sent:", parsed);
    return parsed;
  } catch (err) {
    console.error("Network error calling WhatsApp API:", err);
    return null;
  }
}

// Helper: send simple text reply
function sendText(to, body) {
  return sendWhatsAppMessage({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { body },
  });
}

// Helper: send the "View Services" interactive list menu
function sendServicesMenu(to) {
  return sendWhatsAppMessage({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive: {
      type: "list",
      header: { type: "text", text: "Xeco Group Services" },
      body: {
        text: "Welcome to Xeco Group! I'm your virtual assistant. Tap the button below to choose a service.",
      },
      footer: { text: "Fast • Secure • Automated" },
      action: {
        button: "View Services",
        sections: [
          {
            title: "KRA Tax Services",
            rows: [
              {
                id: "kra_nil",
                title: "File NIL Return",
                description: "Quick zero-income return filing",
              },
              {
                id: "kra_tot",
                title: "File TOT Return",
                description: "Turnover Tax (1.5%) filing & PRN",
              },
            ],
          },
          {
            title: "Payments & Credit",
            rows: [
              {
                id: "buy_airtime",
                title: "Buy Airtime",
                description: "Instant airtime top-up via M-Pesa",
              },
              {
                id: "loans_menu",
                title: "Imara Credit Loans",
                description: "Check limit, apply, or repay loan",
              },
            ],
          },
        ],
      },
    },
  });
}

// Health check for Render / uptime pings
app.get("/healthz", (req, res) => {
  res.status(200).json({ ok: true, graphVersion: GRAPH_VERSION });
});

// 1. Meta Webhook Verification (GET /webhook)
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verified!");
    return res.status(200).send(challenge);
  }
  console.warn("Webhook verification failed.", { mode, tokenMatch: token === VERIFY_TOKEN });
  return res.sendStatus(403);
});

// 2. Incoming WhatsApp Messages (POST /webhook)
app.post("/webhook", async (req, res) => {
  // Always acknowledge Meta immediately so it doesn't retry
  res.sendStatus(200);

  try {
    const body = req.body;
    if (body?.object !== "whatsapp_business_account") return;

    const changes = body?.entry?.flatMap((e) => e.changes || []) || [];

    for (const change of changes) {
      const value = change?.value;
      if (!value) continue;

      // Log delivery/read/failed statuses so you can spot Meta errors
      if (Array.isArray(value.statuses) && value.statuses.length > 0) {
        for (const st of value.statuses) {
          if (st.status === "failed") {
            console.error("Message delivery FAILED:", JSON.stringify(st, null, 2));
          } else {
            console.log(`Status ${st.status} for ${st.recipient_id} (${st.id})`);
          }
        }
      }

      const messages = value.messages || [];
      for (const message of messages) {
        if (isDuplicateMessage(message.id)) continue;

        const from = message.from;
        console.log(`Incoming ${message.type} from ${from}:`, JSON.stringify(message));

        // Case A: User tapped an option inside "View Services"
        if (
          message.type === "interactive" &&
          message.interactive?.type === "list_reply"
        ) {
          const choiceId = message.interactive.list_reply.id;

          if (choiceId === "kra_nil") {
            userSessions.set(from, { step: "awaiting_kra_pin", service: "NIL" });
            await sendText(
              from,
              "Great! Reply with your KRA PIN (e.g. A001234567Z) to start your NIL Return filing."
            );
          } else if (choiceId === "kra_tot") {
            userSessions.set(from, { step: "awaiting_kra_pin", service: "TOT" });
            await sendText(
              from,
              "Great! Reply with your KRA PIN (e.g. A001234567Z) to start your Turnover Tax (1.5%) return."
            );
          } else if (choiceId === "buy_airtime") {
            userSessions.set(from, { step: "awaiting_airtime_details" });
            await sendText(
              from,
              "Please reply with the phone number and airtime amount (e.g. 0712345678 100)."
            );
          } else if (choiceId === "loans_menu") {
            userSessions.set(from, { step: "awaiting_loan_choice" });
            await sendText(
              from,
              "Welcome to Imara Credit! Reply with:\n1. Check Loan Limit\n2. Apply for Loan\n3. Repay Loan"
            );
          } else {
            await sendServicesMenu(from);
          }
          continue;
        }

        // Case B: Normal text message
        if (message.type === "text") {
          const rawText = (message.text?.body || "").trim();
          const lower = rawText.toLowerCase();

          // Reset / menu triggers always reopen the menu
          if (["hi", "hello", "hey", "menu", "start", "0"].includes(lower)) {
            userSessions.delete(from);
            await sendServicesMenu(from);
            continue;
          }

          const session = userSessions.get(from);
          if (session?.step === "awaiting_kra_pin") {
            userSessions.delete(from);
            await sendText(
              from,
              `Received KRA PIN *${rawText.toUpperCase()}* for *${session.service}* filing. We're queuing your request—type *menu* anytime to return.`
            );
            continue;
          }

          if (session?.step === "awaiting_airtime_details") {
            userSessions.delete(from);
            await sendText(
              from,
              `Got it: *${rawText}*. Checking airtime request—type *menu* anytime to return.`
            );
            continue;
          }

          if (session?.step === "awaiting_loan_choice") {
            userSessions.delete(from);
            await sendText(
              from,
              `Selected option *${rawText}* on Imara Credit. Type *menu* anytime to go back.`
            );
            continue;
          }

          await sendServicesMenu(from);
        }
      }
    }
  } catch (err) {
    console.error("Webhook handler error:", err);
  }
});

app.listen(PORT, () => {
  console.log(`Xeco Group bot running on port ${PORT} (Graph ${GRAPH_VERSION})`);
});
