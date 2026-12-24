require("dotenv").config();
const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const GRAPH_URL = `https://graph.facebook.com/v25.0/${PHONE_NUMBER_ID}/messages`;

// Helper: send any payload to WhatsApp Cloud API
async function sendWhatsAppMessage(payload) {
  const res = await fetch(GRAPH_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error("WhatsApp API error:", res.status, errText);
  }
}

// Helper: send simple text reply
function sendText(to, body) {
  return sendWhatsAppMessage({
    messaging_product: "whatsapp",
    to,
    type: "text",
    text: { body },
  });
}

// Helper: send the "☰ View Services" interactive menu
function sendServicesMenu(to) {
  return sendWhatsAppMessage({
    messaging_product: "whatsapp",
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

// 1. Meta Webhook Verification (GET /webhook)
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verified!");
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// 2. Incoming WhatsApp Messages (POST /webhook)
app.post("/webhook", async (req, res) => {
  // Always acknowledge Meta immediately
  res.sendStatus(200);

  const message =
    req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
  if (!message) return;

  const from = message.from; // Customer's WhatsApp number (e.g. 2547...)

  // Case A: Customer typed a normal text message
  if (message.type === "text") {
    const text = message.text.body.trim().toLowerCase();
    if (["hi", "hello", "hey", "menu", "start"].includes(text)) {
      await sendServicesMenu(from);
    } else {
      await sendServicesMenu(from);
    }
    return;
  }

  // Case B: Customer tapped an option inside "View Services"
  if (
    message.type === "interactive" &&
    message.interactive.type === "list_reply"
  ) {
    const choiceId = message.interactive.list_reply.id;

    if (choiceId === "kra_nil") {
      await sendText(
        from,
        "Great! Reply with your KRA PIN (e.g. A001234567Z) to start your NIL Return filing."
      );
    } else if (choiceId === "kra_tot") {
      await sendText(
        from,
        "Great! Reply with your KRA PIN (e.g. A001234567Z) to start your Turnover Tax (1.5%) return."
      );
    } else if (choiceId === "buy_airtime") {
      await sendText(
        from,
        "Please reply with the phone number and airtime amount (e.g. 0712345678 100)."
      );
    } else if (choiceId === "loans_menu") {
      await sendText(
        from,
        "Welcome to Imara Credit! Reply with:\n1. Check Loan Limit\n2. Apply for Loan\n3. Repay Loan"
      );
    }
  }
});

app.listen(PORT, () => {
  console.log(`Xeco Group bot running on port ${PORT}`);
});