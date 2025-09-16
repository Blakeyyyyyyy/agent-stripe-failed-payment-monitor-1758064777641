const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { google } = require('googleapis');
const app = express();

app.use(express.json());

// Gmail setup
const oauth2Client = new google.auth.OAuth2(
  process.env.GMAIL_CLIENT_ID,
  process.env.GMAIL_CLIENT_SECRET,
  'https://developers.google.com/oauthplayground'
);

// You'll need to set this refresh token - for now using a placeholder
oauth2Client.setCredentials({
  refresh_token: process.env.GMAIL_REFRESH_TOKEN
});

const gmail = google.gmail({ version: 'v1', auth: oauth2Client });

let logs = [];
const addLog = (message) => {
  const timestamp = new Date().toISOString();
  logs.push(`[${timestamp}] ${message}`);
  console.log(message);
  // Keep only last 100 logs
  if (logs.length > 100) logs = logs.slice(-100);
};

// Send email function
async function sendFailedPaymentAlert(charge) {
  try {
    const subject = `🚨 Payment Failed - ${charge.amount/100} ${charge.currency.toUpperCase()}`;
    const body = `
Payment Failed Alert

Customer: ${charge.billing_details?.name || 'Unknown'}
Email: ${charge.billing_details?.email || 'Unknown'}
Amount: ${charge.amount/100} ${charge.currency.toUpperCase()}
Charge ID: ${charge.id}
Failure Code: ${charge.outcome?.network_status}
Failure Message: ${charge.outcome?.reason}
Date: ${new Date(charge.created * 1000).toLocaleString()}

View in Stripe: https://dashboard.stripe.com/payments/${charge.id}
    `;

    const message = [
      'Content-Type: text/plain; charset="UTF-8"',
      'MIME-Version: 1.0',
      `Subject: ${subject}`,
      '',
      body
    ].join('\n');

    const encodedMessage = Buffer.from(message)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    await gmail.users.messages.send({
      userId: 'me',
      requestBody: {
        raw: encodedMessage,
      },
    });

    addLog(`✅ Email alert sent for failed payment: ${charge.id}`);
    return true;
  } catch (error) {
    addLog(`❌ Failed to send email for charge ${charge.id}: ${error.message}`);
    return false;
  }
}

// Webhook endpoint for Stripe events
app.post('/webhook', async (req, res) => {
  try {
    const event = req.body;
    addLog(`📡 Received Stripe webhook: ${event.type}`);

    // Handle failed payments
    if (event.type === 'charge.failed') {
      const charge = event.data.object;
      addLog(`💳 Processing failed payment: ${charge.id} - ${charge.amount/100} ${charge.currency}`);
      
      await sendFailedPaymentAlert(charge);
    }
    
    res.json({ received: true });
  } catch (error) {
    addLog(`❌ Webhook error: ${error.message}`);
    res.status(400).json({ error: error.message });
  }
});

// Manual check for recent failed payments
app.post('/check-failed-payments', async (req, res) => {
  try {
    addLog('🔍 Manually checking for recent failed payments...');
    
    const charges = await stripe.charges.list({
      limit: 100,
      created: { gte: Math.floor(Date.now() / 1000) - 86400 } // Last 24 hours
    });

    const failedCharges = charges.data.filter(charge => !charge.paid);
    
    addLog(`Found ${failedCharges.length} failed payments in the last 24 hours`);
    
    let emailsSent = 0;
    for (const charge of failedCharges) {
      const success = await sendFailedPaymentAlert(charge);
      if (success) emailsSent++;
    }

    res.json({
      success: true,
      failedPayments: failedCharges.length,
      emailsSent,
      charges: failedCharges.map(c => ({
        id: c.id,
        amount: c.amount/100,
        currency: c.currency,
        customer: c.billing_details?.email,
        created: new Date(c.created * 1000).toISOString()
      }))
    });
  } catch (error) {
    addLog(`❌ Error checking failed payments: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

// Test endpoint
app.post('/test', async (req, res) => {
  try {
    addLog('🧪 Running test...');
    
    // Test Stripe connection
    const account = await stripe.accounts.retrieve();
    addLog(`✅ Stripe connected: ${account.display_name || account.id}`);
    
    // Test email (send test notification)
    const testCharge = {
      id: 'ch_test_123',
      amount: 2500,
      currency: 'usd',
      billing_details: {
        name: 'Test Customer',
        email: 'test@example.com'
      },
      outcome: {
        network_status: 'declined_by_network',
        reason: 'insufficient_funds'
      },
      created: Math.floor(Date.now() / 1000)
    };
    
    await sendFailedPaymentAlert(testCharge);
    
    res.json({
      success: true,
      message: 'Test completed successfully',
      stripe_account: account.display_name || account.id,
      test_email_sent: true
    });
  } catch (error) {
    addLog(`❌ Test failed: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

// Status endpoint
app.get('/', (req, res) => {
  res.json({
    service: 'Stripe Failed Payment Monitor',
    status: 'running',
    endpoints: [
      'POST /webhook - Receive Stripe webhooks',
      'POST /check-failed-payments - Manual check for failed payments',
      'POST /test - Test connections and send sample alert',
      'GET /health - Health check',
      'GET /logs - View recent activity'
    ],
    uptime: process.uptime(),
    last_activity: logs.length > 0 ? logs[logs.length - 1] : 'No activity yet'
  });
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: {
      stripe_configured: !!process.env.STRIPE_SECRET_KEY,
      gmail_configured: !!(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET)
    }
  });
});

// Logs endpoint
app.get('/logs', (req, res) => {
  res.json({
    logs: logs.slice(-50), // Last 50 logs
    total_logs: logs.length
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  addLog(`🚀 Stripe Failed Payment Monitor started on port ${PORT}`);
});