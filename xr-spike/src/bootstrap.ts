import { bootStage } from './boot-stage.js';

// This entry must stay independent of IWSDK/Three/survey modules. It runs before
// the heavy import graph and can report a chunk failure instead of a frozen page.
document.documentElement.dataset.bootLoader='started';
const report=(stage:string):void=>{
  if(document.documentElement.dataset.bootState==='failed') return;
  document.getElementById('status-title')!.textContent=stage;
  document.getElementById('status-message')!.textContent='Завантажую застосунок…';
};
async function start():Promise<void> {
  report('Завантаження XR-модулів');
  const app=await bootStage('Завантаження XR-модулів',()=>import('./main.js'),15000);
  await bootStage('Запуск застосунку',()=>app.startApp(report),25000);
  document.documentElement.dataset.bootState='done';
}
void start().catch((error:unknown)=>{
  const message=error instanceof Error?error.message:String(error);
  window.dispatchEvent(new CustomEvent('aerolens:boot-error',{detail:message}));
});
