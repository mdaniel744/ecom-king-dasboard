// Integration is restricted to the Apex Relay store. No user-controlled URL or
// credential is sent with this read. The storefront owns order holds and sales.
export const APEX_STORE = "1359cfac-a36c-4e62-ba46-2aae88164181";

type Option = {
  id:string; sku:string; path:string; available:boolean; price:number;
  mpn?:string; gender?:string; ageGroup?:string; category?:string;
  size?:string; system?:string; shipping:string;
};
export async function apexOptions(storeId:string, domain:string | null, locale:string, market:string) {
  if(storeId!==APEX_STORE) return null;
  if(!/^(?:https:\/\/)?(?:www\.)?apexrelaysports\.com\/?$/i.test(domain || "") || locale!=="en" || market!=="US") throw new Error("Unexpected Apex Relay market");
  const res=await fetch("https://www.apexrelaysports.com/api/merchant/variants",{
    headers:{Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(14000)
  });
  if (!res.ok) throw new Error("Apex Relay availability unavailable");
  const data=await res.json();
  if(data.storeId!==APEX_STORE || !Array.isArray(data.variants) || !data.variants.length) throw new Error("Missing Apex Relay variants");
  const variants=new Map<string,Option>();
  for (const v of data.variants as Option[]) {
    if (!v || typeof v.id!=="string" || !v.id || typeof v.available!=="boolean" || !Number.isSafeInteger(v.price) || v.price<=0 ||
      variants.has(v.id) || !/^AR-\d+-\d+$/.test(v.sku) || !/^\/products\/[a-z0-9-]+\?variant=AR-\d+-\d+$/.test(v.path) || !v.path.endsWith("="+v.sku))
      throw new Error("Invalid Apex Relay variant");
    variants.set(v.id,v);
  }
  return variants;
}
export function apexGtin(value?: string | null) {
  const id=value?.trim();
  if (!id || !/^(?:\d{8}|\d{12,14})$/.test(id) || /^0+$/.test(id)) return;
  const sum=Array.from(id).reverse().reduce((s,d,i)=>s+Number(d)*(i%2===0?1:3),0);
  return sum%10===0 ? id : undefined;
}
export function apexAttributes(saved:Record<string,string>,variant:Option) {
  const attrs={...saved};
  const keys=Object.keys(attrs).map(k=>k.toLowerCase().replace(/[ _-]/g,""));
  if (variant.gender && !keys.includes("gender")) attrs.Gender=variant.gender;
  if (variant.ageGroup && !keys.includes("agegroup")) attrs["Age group"]=variant.ageGroup;
  return attrs;
}
