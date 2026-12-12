/* HIB 3.1.208 - visible active-popup test reset */
(()=>{
 "use strict";
 const button=document.getElementById("hibRc208ClearSiteTestData");
 const output=document.getElementById("hibRc208ResetMessage");
 if(!button||!output)return;

 const hostname=value=>{
  try{
   const u=new URL(String(value||""));
   return /^https?:$/.test(u.protocol)
    ?u.hostname.toLowerCase().replace(/^www\./,""):"";
  }catch(_){return "";}
 };

 button.addEventListener("click",async()=>{
  button.disabled=true;
  try{
   const active=(await browser.tabs.query({
    active:true,currentWindow:true
   }))[0];
   const host=hostname(active?.url);
   if(!host){
    output.textContent="Select the site tab, then reopen HIB.";
    return;
   }

   if(!confirm(
    "Clear HIB test data for "+host+"?\n\n"+
    "Removes saved landing and verified-video results for this site "+
    "and reloads its open tabs.\n\n"+
    "Website cookies, login, registration, learned rules, "+
    "and player settings are preserved."
   )){
    output.textContent="Reset cancelled.";
    return;
   }

   const keys=[
    "hibRc122LandingPages",
    "hibRc291VerifiedEpisodeMedia"
   ];
   const saved=await browser.storage.local.get(keys);
   const landing={...(saved[keys[0]]||{})};
   const media={...(saved[keys[1]]||{})};

   const same=value=>hostname(value)===host;
   const siteName=value=>
    String(value||"").toLowerCase().replace(/^www\./,"")===host;

   const isLanding=(key,value)=>
    same(key)||same(value?.url)||same(value?.destination)||
    siteName(value?.host);
   const isMedia=(key,value)=>
    same(key)||same(value?.origin)||same(value?.destination)||
    same(value?.cacheKey);

   let landingRemoved=0,mediaRemoved=0;
   for(const [key,value] of Object.entries(landing)){
    if(isLanding(key,value)){
     delete landing[key];
     landingRemoved++;
    }
   }
   for(const [key,value] of Object.entries(media)){
    if(isMedia(key,value)){
     delete media[key];
     mediaRemoved++;
    }
   }

   await browser.storage.local.set({
    [keys[0]]:landing,
    [keys[1]]:media
   });

   const verified=await browser.storage.local.get(keys);
   if(
    Object.entries(verified[keys[0]]||{}).some(
     ([key,value])=>isLanding(key,value)
    )||
    Object.entries(verified[keys[1]]||{}).some(
     ([key,value])=>isMedia(key,value)
    )
   )throw Error("Saved test-data verification failed");

   let reloaded=0,failed=0;
   for(const tab of await browser.tabs.query({})){
    if(tab.id==null||!same(tab.url))continue;
    try{
     await browser.tabs.reload(tab.id);
     reloaded++;
    }catch(_){failed++;}
   }

   output.textContent=
    "Cleared "+landingRemoved+" landing and "+
    mediaRemoved+" verified-video results; "+
    reloaded+" tabs reloaded"+
    (failed?"; "+failed+" reload failures":"")+
    ". Login and settings preserved.";

   console.info("[HIB 3.1.208]",{
    status:"SITE_TEST_DATA_RESET",host,
    landingRemoved,mediaRemoved,reloaded,failed
   });
  }catch(error){
   output.textContent="Reset failed: "+String(error);
  }finally{
   button.disabled=false;
  }
 });
})();
