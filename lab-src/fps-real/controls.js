Object.assign(window,{lab:{draw,player,step,enemies,shots,cameraPose,reset,view,updateHUD,fire,pulse,queue,base,renderer,scene,hero,
    pose:(yaw,pitch)=>{player.yaw=yaw;player.pitch=pitch},
    get state(){return {mode,elapsed,wave,waveTime,kills,third,pulseCD,hp:player.hp,bp:base.hp}},
    run(t,bot=false) {
      for(let i=0;i<Math.round(t*60)&&mode==='play';i++){
        if(bot){
          const e=enemies.filter(e=>!e.dying).sort((a,b)=>distance(a,player)-distance(b,player))[0];
          if(e) {
            player.yaw=Math.atan2(player.x-e.x,player.z-e.z);
            player.pitch=Math.atan2(e.y+1.27-player.y-1.764,distance(player,e));
            if(cooldown<=0){cameraPose();fire()}
          }
        }
        step(1/60);
      }
      updateHUD();
      return this.state;
    },
    next(n){
      while(wave<n&&mode==='play'&&elapsed<180)this.run(.05,true);
      this.pose(0,-.072);
      return this.state;
    }
}});
