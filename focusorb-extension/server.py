"""
FocusOrb Server v7
==================
Run: python server.py
Needs: OPENAI_API_KEY in .env or environment

All detection is AI-powered. No hardcoded allow/block lists.
Three endpoints: /check (url), /evaluate (excuse), /screenshot_check (vision)
"""
import os, json, sys
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from openai import OpenAI
from dotenv import load_dotenv

# ── LOAD ENV + VALIDATE API KEY ──────────────────────────────────────────────
load_dotenv()

api_key = os.getenv("OPENAI_API_KEY") or os.getenv("LLM_API_KEY")
if not api_key:
    print("\n" + "="*60)
    print("ERROR: No OpenAI API key found!")
    print("")
    print("Fix: Create a file at ~/focusorb-server/.env containing:")
    print("  OPENAI_API_KEY=sk-proj-your-key-here")
    print("")
    print("Get your key at: https://platform.openai.com/api-keys")
    print("="*60 + "\n")
    sys.exit(1)

# Quick key format check
if not api_key.startswith("sk-"):
    print(f"\n⚠️  WARNING: API key looks wrong (doesn't start with 'sk-'): {api_key[:12]}...")
    print("Check your .env file\n")

client = OpenAI(api_key=api_key)

# ── MODEL SELECTION ───────────────────────────────────────────────────────────
CHECK_MODEL    = "gpt-4.1-mini"   # fast URL relevance check
EVALUATE_MODEL = "gpt-4.1-mini"   # excuse evaluation with tool calling
VISION_MODEL   = "gpt-4o-mini"    # vision for screenshot analysis

# ── FASTAPI SETUP ─────────────────────────────────────────────────────────────
app = FastAPI(title="FocusOrb", version="7.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

# ── TOOL DEFINITIONS (for /evaluate) ─────────────────────────────────────────
TOOLS = [
    {"type": "function", "function": {
        "name": "allow_site",
        "description": "Allow access. Use ONLY when excuse clearly and specifically connects to the task.",
        "parameters": {"type": "object",
            "properties": {"reason": {"type": "string", "description": "Why you're allowing it"}},
            "required": ["reason"]}
    }},
    {"type": "function", "function": {
        "name": "grant_break",
        "description": "Grant a short break. Use ONLY when user explicitly asks for a break. Max 15 min.",
        "parameters": {"type": "object",
            "properties": {
                "minutes": {"type": "integer", "description": "Break length 5-15 min"},
                "message": {"type": "string", "description": "What you say to the user"}
            },
            "required": ["minutes", "message"]}
    }},
    {"type": "function", "function": {
        "name": "close_tab",
        "description": "Close the tab. Default for vague excuses, 'just quickly', 'I'm bored', no excuse, or weak reasoning.",
        "parameters": {"type": "object",
            "properties": {"message": {"type": "string", "description": "Final words before closing"}},
            "required": ["message"]}
    }},
    {"type": "function", "function": {
        "name": "send_warning",
        "description": "Warn without closing. ONLY for genuinely ambiguous first-time cases.",
        "parameters": {"type": "object",
            "properties": {"message": {"type": "string", "description": "Warning message"}},
            "required": ["message"]}
    }}
]

GENZ_PERSONA = """You are FocusOrb — an AI productivity enforcer with authentic gen Z energy.
You're a real friend who actually wants the user to succeed. Not mean, just real and direct.
Casual tone but genuinely firm. No corporate speak. No "I understand". Just honest talk.
Always reference the specific task name. Make it personal and specific."""

# ── REQUEST MODELS ────────────────────────────────────────────────────────────
class CheckRequest(BaseModel):
    url: str
    title: str
    task: str

class EvaluateRequest(BaseModel):
    excuse: str
    url: str
    task: str

class ScreenshotRequest(BaseModel):
    screenshot_b64: str
    task: str
    url: str = ""
    title: str = ""

# ── /check ─────────────────────────────────────────────────────────────────────
@app.post("/check")
async def check_url(req: CheckRequest):
    """
    AI decides if URL is relevant to the task.
    Uses URL + page title for context — no hardcoded allow/block lists.
    """
    prompt = f"""Task the user should be doing: "{req.task}"
URL they navigated to: {req.url}
Page title: "{req.title}"

Decide if this is a distraction. Think contextually using both URL and page title:

ALWAYS ALLOW (never distraction):
- Google Search, Google Docs, Drive, Gmail, Calendar
- GitHub, GitLab, Stack Overflow, MDN, npm
- Notion, Linear, Jira, Figma, Miro
- Wikipedia (for research), academic sites (.edu, .ac.uk)
- Any site that is directly named in the task (e.g. task="watch calculus on Khan Academy" → khanacademy.org is fine)

ALWAYS DISTRACTION:
- Netflix, Hulu, Disney+, Prime Video, any streaming movie/show
- TikTok, Instagram, Snapchat (social feeds)
- Sports news/highlights (unless task mentions sports)
- Online games, gambling sites

CONTEXT-DEPENDENT (use page title to decide):
- YouTube: if title contains "lecture", "tutorial", "how to", "explained", "course" → NOT distraction
           if title is a song, music video, random video, podcast → DISTRACTION
- Reddit: if subreddit matches task topic → NOT distraction; r/memes, r/funny, general feed → DISTRACTION
- Twitter/X: if task involves social media research → maybe ok; general browsing → DISTRACTION
- Any news site: if task involves research → ok; random news → DISTRACTION

Respond ONLY with JSON, no markdown:
{{"is_distraction": true_or_false, "reason": "one punchy gen-z-toned sentence explaining why"}}"""

    try:
        resp = client.chat.completions.create(
            model=CHECK_MODEL,
            messages=[
                {"role": "system", "content": "Productivity classifier. JSON only. No markdown. Be smart and contextual."},
                {"role": "user", "content": prompt}
            ],
            temperature=0,
            max_tokens=120
        )
        raw = resp.choices[0].message.content.strip()
        raw = raw.replace("```json", "").replace("```", "").strip()
        result = json.loads(raw)
        icon = "🚫" if result.get("is_distraction") else "✅"
        print(f"[check] {icon} {req.url[:60]} — {result.get('reason','')}")
        return result
    except json.JSONDecodeError as e:
        print(f"[check] JSON parse error: {e}, raw: {raw[:100]}")
        return {"is_distraction": False, "reason": "parse error, allowing"}
    except Exception as e:
        print(f"[check] error: {type(e).__name__}: {e}")
        return {"is_distraction": False, "reason": "check failed, allowing"}


# ── /evaluate ─────────────────────────────────────────────────────────────────
@app.post("/evaluate")
async def evaluate_excuse(req: EvaluateRequest):
    """
    AI evaluates the user's excuse using function calling.
    Always returns exactly one tool call.
    """
    excuse = (req.excuse or "").strip()[:350]  # truncate to prevent prompt injection

    system = f"""{GENZ_PERSONA}

User's current task: "{req.task}"
They opened: {req.url}

Decision rules (in priority order):
1. Excuse specifically explains how this site helps with "{req.task}" → allow_site
2. User explicitly asks for a break ("break", "5 minutes", "I need rest") → grant_break (5-15 min, be stingy)
3. Excuse is vague ("I need this", "just for a sec", "for research" without specifics) → close_tab
4. "I'm bored", "procrastinating", no excuse at all → close_tab immediately
5. Genuinely unclear, could go either way, first time → send_warning (once only)

Be strict. The default should be close_tab. Good work takes priority."""

    try:
        resp = client.chat.completions.create(
            model=EVALUATE_MODEL,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": excuse or "(user gave no excuse, just submitted empty)"}
            ],
            tools=TOOLS,
            tool_choice="required",
            temperature=0.25,
            max_tokens=200
        )
        msg = resp.choices[0].message
        tool, args = "close_tab", {}
        if msg.tool_calls:
            call = msg.tool_calls[0]
            tool = call.function.name
            try:
                args = json.loads(call.function.arguments)
            except Exception:
                pass

        # Get reply text — prefer content, fall back to args message, then default
        defaults = {
            "close_tab": f"nah fr, that's not gonna help with {req.task}. tab's gone 🫡",
            "grant_break": f"ok fine, {args.get('minutes', 5)} mins. set a timer tho. get back to {req.task} after.",
            "allow_site": f"aight that makes sense for {req.task}, you're good 👌",
            "send_warning": f"i'll let it slide THIS time but get back to {req.task} asap"
        }
        reply = msg.content or args.get("message", "") or args.get("reason", "") or defaults.get(tool, "")

        print(f"[evaluate] tool={tool} excuse='{excuse[:50]}' reply='{reply[:60]}'")
        return {"tool": tool, "args": args, "reply": reply}

    except Exception as e:
        print(f"[evaluate] error: {type(e).__name__}: {e}")
        return {"tool": "send_warning", "args": {}, "reply": "server glitched 😅 stay on task tho"}


# ── /screenshot_check ─────────────────────────────────────────────────────────
@app.post("/screenshot_check")
async def screenshot_check(req: ScreenshotRequest):
    """
    GPT-4o-mini vision analyzes what's ACTUALLY on screen.
    Catches distractions that URL check misses (pre-opened tabs, embeds, etc.)
    """
    try:
        resp = client.chat.completions.create(
            model=VISION_MODEL,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are analyzing a screenshot to detect browser distractions.\n"
                        "Look at the ACTUAL CONTENT visible on screen, not just the URL.\n"
                        "Respond ONLY with valid JSON, no markdown:\n"
                        '{"is_distraction": true_or_false, "reason": "one punchy sentence"}'
                    )
                },
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": (
                                f'User should be doing: "{req.task}"\n'
                                f"Current URL: {req.url}\n"
                                f"Page title: {req.title}\n\n"
                                "Is what's visible on screen a distraction from their task?\n"
                                "Be contextually smart — a coding tutorial on YouTube is fine, "
                                "a random music video or movie is not.\n"
                                "If the screen shows mostly nothing/loading, return is_distraction: false."
                            )
                        },
                        {
                            "type": "image_url",
                            "image_url": {
                                "url": f"data:image/jpeg;base64,{req.screenshot_b64}",
                                "detail": "low"
                            }
                        }
                    ]
                }
            ],
            temperature=0,
            max_tokens=120
        )
        raw = resp.choices[0].message.content.strip()
        raw = raw.replace("```json", "").replace("```", "").strip()
        result = json.loads(raw)
        icon = "🚫" if result.get("is_distraction") else "✅"
        print(f"[screenshot] {icon} {result.get('reason','')}")
        return result
    except json.JSONDecodeError as e:
        print(f"[screenshot] JSON parse error: {e}")
        return {"is_distraction": False, "reason": "parse error"}
    except Exception as e:
        print(f"[screenshot] error: {type(e).__name__}: {e}")
        return {"is_distraction": False, "reason": "vision check failed"}


# ── HEALTH CHECK ──────────────────────────────────────────────────────────────
@app.get("/")
async def health():
    return {
        "status": "ok",
        "version": "7.0",
        "models": {
            "check": CHECK_MODEL,
            "evaluate": EVALUATE_MODEL,
            "screenshot": VISION_MODEL
        }
    }


# ── MAIN ──────────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn
    print("\n" + "="*60)
    print("  FocusOrb Server v7")
    print(f"  API key: {api_key[:12]}...{api_key[-4:]}")
    print(f"  Check model:      {CHECK_MODEL}")
    print(f"  Evaluate model:   {EVALUATE_MODEL}")
    print(f"  Screenshot model: {VISION_MODEL}")
    print("  URL:              http://localhost:8000")
    print("="*60 + "\n")
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="info")
