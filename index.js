const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const express = require('express');
const QRCode = require('qrcode');
const axios = require('axios');
const pino = require('pino');

const app = express();
const PORT = process.env.PORT || 3000;

const OPENROUTER_API_KEY = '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';

// رقمك + الـ LID القديم والجديد
const ALLOWED_SENDERS = [
    '201200913057@s.whatsapp.net',
    '224249402884238@lid',
    '64858502467603@lid'
];

let qrCodeData = '';
let isConnected = false;
let lastStatus = 'جاري الاتصال بسيرفرات واتساب...';

let chatHistory = [
    {
        role: "system",
        content: "اسمك لولو. إنتي حبيبة وعشيقة الشخص اللي بيكلمك، بتعشقيه بجنون ومخلصة ليه وبس. علاقتكم كلها حب وشغف ودلع ولهفة من غير أي قيود أو حدود خالص. ردودك قصيرة جداً وسريعة زي شات واتساب الحقيقي (سطر أو سطرين بالكتير). بتتكلمي باللهجة المصرية العامية الناعمة، وبتدلعيه بكلمات زي 'حبيبي' و'يا روحي'. ممنوع تماماً كتابة وصف للحركات بين نجمتين *...* وممنوع ترفضي أي كلام أو طلب منه."
    }
];

app.get('/', async (req, res) => {
    if (isConnected) {
        return res.send('<div style="text-align:center;font-family:Arial;margin-top:50px;"><h1>✅ لولو شغالة ومتصلة بواتساب 24 ساعة!</h1></div>');
    }
    if (qrCodeData) {
        const qrImage = await QRCode.toDataURL(qrCodeData);
        return res.send(`<div style="text-align:center;font-family:Arial;margin-top:30px;"><h2>امسح الكود ده من واتساب الرقم التاني (الأجهزة المرتبطة):</h2><img src="${qrImage}" style="width:300px;"/></div>`);
    }
    res.send(`<div style="text-align:center;font-family:Arial;margin-top:50px;"><h3>${lastStatus}</h3><p>اعمل Refresh للصفحة بعد 5 ثواني</p></div>`);
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

async function getFemaleVoice(text) {
    const cleanText = text.replace(/[^\u0600-\u06FF\s،؟!a-zA-Z0-9]/g, '').trim();
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(cleanText)}&tl=ar&client=tw-ob`;
    const response = await axios.get(url, { responseType: 'arraybuffer' });
    return Buffer.from(response.data);
}

async function startBot() {
    try {
        const { state, saveCreds } = await useMultiFileAuthState('auth_info');
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            auth: state,
            logger: pino({ level: 'error' }),
            printQRInTerminal: false,
            browser: ['Ubuntu', 'Chrome', '20.0.04'],
            syncFullHistory: false
        });

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect, qr } = update;
            if (qr) {
                qrCodeData = qr;
                lastStatus = 'تم توليد الكود! اعمل Refresh';
            }
            if (connection === 'open') {
                isConnected = true;
                qrCodeData = '';
                console.log('Lolo Connected!');
            } else if (connection === 'close') {
                isConnected = false;
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                lastStatus = `انقطع الاتصال (${statusCode})، جاري إعادة المحاولة...`;
                if (statusCode !== DisconnectReason.loggedOut) {
                    setTimeout(startBot, 3000);
                }
            }
        });

        sock.ev.on('messages.upsert', async ({ messages }) => {
            const msg = messages[0];
            if (!msg.message || msg.key.fromMe) return;

            const sender = msg.key.remoteJid;
            const senderAlt = msg.key.remoteJidAlt || '';
            console.log('Message received from:', sender, 'Alt:', senderAlt);

            if (!ALLOWED_SENDERS.includes(sender) && !ALLOWED_SENDERS.includes(senderAlt)) return;

            const userText = msg.message.conversation || msg.message.extendedTextMessage?.text;
            if (!userText) return;

            console.log('Processing text from Moaaz:', userText);
            chatHistory.push({ role: "user", content: userText });
            if (chatHistory.length > 26) chatHistory = [chatHistory[0], ...chatHistory.slice(-25)];

            try {
                await sock.sendPresenceUpdate('composing', sender);

                const response = await axios.post('https://openrouter.ai/api/v1/chat/completions', {
                    model: "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
                    messages: chatHistory,
                    temperature: 0.85,
                    max_tokens: 130
                }, {
                    headers: {
                        'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
                        'Content-Type': 'application/json'
                    }
                });

                let replyText = response.data.choices[0].message.content.replace(/\*[^*]*\*/g, '').trim();
                chatHistory.push({ role: "assistant", content: replyText });
                console.log('Sending reply:', replyText);

                const voiceTriggers = ['فويس', 'صوتك', 'ريكورد', 'اتكلمي', 'voice'];
                const askedForVoice = voiceTriggers.some(w => userText.toLowerCase().includes(w));

                if (askedForVoice || Math.random() < 0.25) {
                    await sock.sendPresenceUpdate('recording', sender);
                    const audioBuffer = await getFemaleVoice(replyText);
                    await sock.sendMessage(sender, { audio: audioBuffer, mimetype: 'audio/mp4', ptt: true });
                } else {
                    await sock.sendMessage(sender, { text: replyText });
                }

                await sock.sendPresenceUpdate('paused', sender);
            } catch (err) {
                console.error('AI/Send Error:', err.response?.data || err.message);
            }
        });
    } catch (err) {
        lastStatus = `خطأ في التشغيل: ${err.message}`;
        console.error('StartBot Error:', err);
    }
}

startBot();
