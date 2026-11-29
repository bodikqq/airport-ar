/** Bound imports/runtime initialization, including rejection and late cleanup. */
export function bootStage<T>(
  stage: string,
  load: () => Promise<T>,
  timeoutMs: number,
  disposeLate?: (value:T)=>void,
):Promise<T> {
  return new Promise<T>((resolve,reject)=>{
    let settled=false;
    const timer=setTimeout(()=>{
      settled=true;
      reject(new Error(`${stage}: перевищено час очікування (${Math.round(timeoutMs/1000)} с). Натисніть «Перезавантажити».`));
    },timeoutMs);
    try {
      void load().then(value=>{
        if(settled) {
          try {disposeLate?.(value);}catch { /* Timed-out initialization stays failed. */ }
          return;
        }
        settled=true;clearTimeout(timer);resolve(value);
      },error=>{
        if(settled) return;
        settled=true;clearTimeout(timer);reject(error);
      });
    }catch(error) {settled=true;clearTimeout(timer);reject(error);}
  });
}
