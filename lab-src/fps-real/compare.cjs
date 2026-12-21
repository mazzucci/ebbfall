const {chromium}=require('playwright-core');
const fs=require('fs');
(async()=>{
  const env={...process.env};
  if(fs.existsSync('/tmp/ebbfall-ipc.so'))env.LD_PRELOAD='/tmp/ebbfall-ipc.so';
  const browser=await chromium.launch({env,args:['--no-zygote','--single-process','--disable-gpu','--disable-gpu-vsync','--disable-frame-rate-limit']});
  const page=await browser.newPage();
  const dir='target/fps-real/';
  const preview=process.argv[2];
  const files=preview?process.argv.slice(3):['desktop-start','desktop-wave3','desktop-chase','desktop-base','touch-wave3'].flatMap(name=>['stylized-'+name,name]);
  const images=files.map(file=>'data:image/png;base64,'+fs.readFileSync(dir+file+'.png').toString('base64'));
  const result=await page.evaluate(async({images,preview})=>{
    const c=document.createElement('canvas'),ctx=c.getContext('2d');
    const w=preview?640:1280,top=preview?0:74;
    c.width=w*2+8;c.height=preview?Math.ceil(images.length/2)*364:top+4*728+390;
    ctx.fillStyle='#101924';ctx.fillRect(0,0,c.width,c.height);
    if(!preview){
      ctx.fillStyle='#f5f8fb';ctx.font='bold 28px Arial';
      ctx.fillText('STYLIZED',24,47);ctx.fillText('REALISTIC',1312,47);
    }
    for(const [i,src] of images.entries()){
      const im=new Image();im.src=src;await im.decode();
      const width=preview?w:im.width;
      ctx.drawImage(im,(i%2)*(w+8)+(w-width)/2,top+Math.floor(i/2)*(preview?364:728),width,width*im.height/im.width);
    }
    return c.toDataURL();
  },{images,preview});
  fs.writeFileSync(dir+(preview||'compare')+'.png',Buffer.from(result.split(',')[1],'base64'));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
