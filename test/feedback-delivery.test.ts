import { describe, expect, it } from "vitest";
import { deliverIssue, marker } from "../server/shared/feedback-delivery.mjs";
const key="a".repeat(32), url="https://github.com/AltusRex/OurSpace/issues/42";
const row={export_key:key,created_at:1796390000,retry:true};
const issue={title:"Feedback",body:"plain text",labels:["feedback"]};
describe("feedback recovery",()=>{
  it("reconciles a previously created issue without POSTing again",async()=>{
    let calls=0;
    const found=await deliverIssue(row,issue,"token",async(_url,init)=>{
      calls++;expect(init.method).toBe("GET");
      return Response.json([{html_url:url,body:issue.body+"\n"+marker(key)}]);
    });
    expect(found).toBe(url);expect(calls).toBe(1);
  });
  it("does not POST if lookup fails",async()=>{
    await expect(deliverIssue(row,issue,"token",async(_url,init)=>{
      expect(init.method).toBe("GET");return new Response(null,{status:503});
    })).rejects.toThrow("HTTP 503");
  });
  it("creates only after a completed clean lookup",async()=>{
    const calls:string[]=[];
    const found=await deliverIssue(row,issue,"token",async(_url,init)=>{
      calls.push(init.method!);
      if(init.method==="GET")return Response.json([]);
      expect(JSON.parse(String(init.body)).body).toContain(marker(key));
      return Response.json({html_url:url});
    });
    expect(found).toBe(url);expect(calls).toEqual(["GET","POST"]);
  });
  it("uses a redirect mode Cloudflare Workers accept, and refuses to follow redirects",async()=>{
    const modes:string[]=[];
    await expect(deliverIssue({...row,retry:false},issue,"token",async(_url,init)=>{
      modes.push(String(init.redirect));
      return new Response(null,{status:302,headers:{Location:"https://example.com/"}});
    })).rejects.toThrow("HTTP 302");
    // workerd throws on "error"; only "follow" and "manual" are valid there.
    expect(modes).toEqual(["manual"]);
  });
});
