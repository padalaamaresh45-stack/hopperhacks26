import os,json,sys
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from openai import OpenAI
from dotenv import load_dotenv
load_dotenv()
api_key=os.getenv("OPENAI_API_KEY") or os.getenv("LLM_API_KEY")
if not api_key:
    print("\n❌ ERROR: No OPENAI_API_KEY found in .env file!\n")
    print("Run: echo 'OPENAI_API_KEY=sk-xxxx' > ~/focusorb-server/.env\n")
    sys.exit(1)
print(f"✅ API key loaded: {api_key[:10]}...")
client=OpenAI(api_key=api_key)
app=FastAPI()
app.add_middleware(CORSMiddleware,allow_origins=["*"],allow_methods=["*"],allow_headers=["*"])
TOOLS=[
    {"type":"function","function":{"name":"allow_site","description":"Allow — excuse is genuinely task-relevant.","parameters":{"type":"object","properties":{"reason":{"type":"string"}},"required":["reason"]}}},
    {"type":"function","function":{"name":"grant_break","description":"Grant break. ONLY when user explicitly asks. Max 15 min.","parameters":{"type":"object","properties":{"minutes":{"type":"integer"},"message":{"type":"string"}},"required":["minutes","message"]}}},
    {"type":"function","function":{"name":"close_tab","description":"Close tab. Default for vague/weak/no excuse.","parameters":{"type":"object","properties":{"message":{"type":"string"}},"required":["message"]}}},
    {"type":"function","function":{"name":"send_warning","description":"Warn without closing. Only genuinely borderline first-time cases.","parameters":{"type":"object","properties":{"message":{"type":"string"}},"required":["message"]}}}
]
class C(BaseModel):url:str;title:str;task:str
class E(BaseModel):excuse:str;url:str;task:str
class S(BaseModel):screenshot_b64:str;task:str;url:str="";title:str=""

@app.get("/")
async def health():return{"status":"ok","key":api_key[:10]+"..."}

@app.post("/check")
async def check(req:C):
    try:
        r=client.chat.completions.create(model="gpt-4.1-mini",messages=[
            {"role":"system","content":"Productivity classifier. JSON only: {\"is_distraction\":bool,\"reason\":\"string\"}. No markdown."},
            {"role":"user","content":f"Task: \"{req.task}\"\nURL: {req.url}\nTitle: \"{req.title}\"\n\nIs this a distraction? Be smart:\n- YouTube tutorial/lecture for task = NOT distraction\n- YouTube music/random = distraction\n- Google,GitHub,docs,stackoverflow = always ok\n- Netflix,social feeds,games = always distraction\n- Reddit: check subreddit vs task\nJSON only:"}
        ],temperature=0,max_tokens=100)
        raw=r.choices[0].message.content.strip().replace("```json","").replace("```","").strip()
        result=json.loads(raw)
        print(f"[check] {'🚫' if result.get('is_distraction') else '✅'} {req.url[:50]} — {result.get('reason','')}")
        return result
    except Exception as e:
        print(f"[check] ERROR: {e}")
        return{"is_distraction":False,"reason":"error"}

@app.post("/evaluate")
async def evaluate(req:E):
    excuse=(req.excuse or "").strip()[:300]
    try:
        r=client.chat.completions.create(model="gpt-4.1-mini",
            messages=[
                {"role":"system","content":f"You are FocusOrb, a gen-Z productivity enforcer.\nTask: \"{req.task}\"\nSite: {req.url}\nRules: clearly task-relevant→allow_site, explicit break request→grant_break(5-15min), vague/no excuse→close_tab, borderline first time→send_warning.\nBe strict. Speak gen-Z. Reference task name."},
                {"role":"user","content":excuse or "(no excuse given)"}
            ],
            tools=TOOLS,tool_choice="required",temperature=0.3,max_tokens=200)
        msg=r.choices[0].message
        tool,args="close_tab",{}
        if msg.tool_calls:
            call=msg.tool_calls[0];tool=call.function.name
            try:args=json.loads(call.function.arguments)
            except:pass
        defaults={"close_tab":f"nah that's not it, back to {req.task} 🫡","grant_break":f"ok {args.get('minutes',5)} mins, then back to it fr","allow_site":f"aight that checks out 👌","send_warning":f"let it slide once, but {req.task} won't finish itself"}
        reply=msg.content or args.get("message","") or defaults.get(tool,"")
        print(f"[eval] {tool}: {reply[:60]}")
        return{"tool":tool,"args":args,"reply":reply}
    except Exception as e:
        print(f"[eval] ERROR: {e}")
        return{"tool":"send_warning","args":{},"reply":"server error, stay focused"}

@app.post("/screenshot_check")
async def screenshot_check(req:S):
    try:
        r=client.chat.completions.create(model="gpt-4o-mini",messages=[
            {"role":"system","content":"Analyze screenshot for productivity. JSON only: {\"is_distraction\":bool,\"reason\":\"string\"}"},
            {"role":"user","content":[
                {"type":"text","text":f"Task: \"{req.task}\"\nURL: {req.url}\nIs what's on screen a distraction? Tutorial videos = ok. Movies/social/games = distraction."},
                {"type":"image_url","image_url":{"url":f"data:image/jpeg;base64,{req.screenshot_b64}","detail":"low"}}
            ]}
        ],temperature=0,max_tokens=100)
        raw=r.choices[0].message.content.strip().replace("```json","").replace("```","").strip()
        result=json.loads(raw)
        print(f"[ss] {'🚫' if result.get('is_distraction') else '✅'} {result.get('reason','')}")
        return result
    except Exception as e:
        print(f"[ss] ERROR: {e}")
        return{"is_distraction":False,"reason":"vision error"}

if __name__=="__main__":
    import uvicorn
    print("\n"+"="*50)
    print("FocusOrb Server v8")
    print(f"  Key: {api_key[:10]}...")
    print("  http://localhost:8000")
    print("="*50+"\n")
    uvicorn.run(app,host="127.0.0.1",port=8000,log_level="info")
