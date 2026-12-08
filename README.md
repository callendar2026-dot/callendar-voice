# Callendar – שרת קול עם הקלדה

השרת יושב בין Vapi ל-ElevenLabs. Vapi שולח לו כל משפט שמיכל עומדת לומר, והוא מחזיר את הקול של Danit.
כשהמשפט מכיל "בודקת", "רושמת", "מעדכנת", "מזינה", "מחפשת" או "אבדוק" (או את הסימון `[הקלדה]`), מתנגנות אחריו כשלוש שניות של הקלדה.
רעש המסעדה ממשיך להתנגן ברקע דרך Vapi כמו קודם.

## מה צריך
- את קובץ ההקלדה (MP3) בקישור ציבורי, למשל ב-catbox.moe.
- מפתח ה-API של ElevenLabs (זה שיצרת ל-Vapi).
- ה-Voice ID של Danit.
- סיסמה שתמציא (VAPI_SECRET), למשל מחרוזת אקראית ארוכה.

## העלאה ל-Render (בערך 10 דקות)
1. ב-GitHub: New repository ← `callendar-voice` ← Private ← Create.
   ואז Add file ← Upload files ← גוררים את `server.js`, `package.json`, `Dockerfile`, `README.md` ← Commit.
2. ב-render.com: נרשמים עם GitHub ← New ← Web Service ← בוחרים את הריפו.
   - Language: **Docker**
   - Region: **Frankfurt** (הכי קרוב לישראל)
   - Instance: **Starter** (7$ לחודש). בחינם השרת נרדם אחרי 15 דקות, והשיחה הראשונה אחרי זה תיכשל.
3. Environment Variables:

| שם | ערך |
|---|---|
| `ELEVENLABS_API_KEY` | המפתח מ-ElevenLabs |
| `VOICE_ID` | ה-Voice ID של Danit |
| `MODEL_ID` | `eleven_v4_turbo` |
| `VAPI_SECRET` | הסיסמה שהמצאת |
| `TYPING_URL` | הקישור ל-MP3 של ההקלדה |
| `TYPING_VOLUME` | `0.45` (להגדיל או להקטין לפי הצורך) |

4. Create Web Service. כשמופיע Live, פותחים את `https://<השם>.onrender.com/health` ואמור להופיע `ok`.

## חיבור ב-Vapi
העוזרת ← Voice ← Voice model: **Custom Voice**
- Server URL: `https://<השם>.onrender.com/tts`
- Secret / Header: `X-VAPI-SECRET` עם אותה סיסמה (או Custom Credential מסוג Bearer/Header)
- Timeout: 20 שניות
- Fallback voice: ElevenLabs ← Danit, כדי שאם השרת נופל השיחה לא תיפול.
- Background Sound נשאר Custom עם קישור המסעדה.

## כיוונון
- עוצמת ההקלדה: `TYPING_VOLUME` (0.3 שקט יותר, 0.7 חזק יותר).
- מילים שמפעילות הקלדה: `TRIGGERS`, למשל `בודקת|רושמת|מעדכנת`.
- רגש בקול: `STABILITY` (נמוך יותר = יותר אינטונציה), `SIMILARITY`.

## בדיקה מקומית
```
ELEVENLABS_API_KEY=... VOICE_ID=... TYPING_URL=... node server.js
curl -X POST localhost:3000/tts -H 'content-type: application/json' \
  -d '{"message":{"type":"voice-request","text":"רגע אחד, אני בודקת עבורכם במערכת...","sampleRate":24000}}' > out.pcm
ffmpeg -f s16le -ar 24000 -ac 1 -i out.pcm out.wav
```
