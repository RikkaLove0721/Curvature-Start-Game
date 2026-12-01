import RAPIER from '@dimforge/rapier3d-compat';
import { createBlueprint, placeCell, compile } from './src/parts.js';
import { createPhysics, stepPhysics } from './src/physics.js';
import { WEAPONS } from './src/guns.js';
await RAPIER.init();
const bp = createBlueprint();
for (let x=-1;x<=1;x++) for (let z=-2;z<=2;z++) placeCell(bp,x,0,z,'frame');
placeCell(bp,0,1,-1,'engine'); placeCell(bp,0,1,2,'seat',0);
placeCell(bp,2,0,2,'steer',0,'s'); placeCell(bp,-2,0,2,'steer',0,'s');
placeCell(bp,2,0,-2,'drive',0,'s'); placeCell(bp,-2,0,-2,'drive',0,'s');
const p = createPhysics(RAPIER,{playerSpec:compile(bp,{id:'player'}),enemySpec:compile(bp,{id:'enemy'}),flat:true,barrels:false});
const t = p.player.chassis.translation();
const def = WEAPONS.ap;
p.player.curve.charge = 1; p.player.curve.active = true;
p.projectiles.push({id:1,owner:p.enemy,type:def.type,weapon:def.key,def,x:t.x,y:t.y+0.15,z:t.z-16,vx:0,vy:0,vz:def.speed,life:2});
for (let i=0;i<20;i++){
  stepPhysics(p,[{steer:0,throttle:0,brake:false,fire:false,boost:false,curve:true},{steer:0,throttle:0,brake:false,fire:false,boost:false,curve:true}]);
  const s = p.projectiles[0];
  console.log(i, 'active', p.player.curve.active, s? `x=${s.x.toFixed(2)} z=${s.z.toFixed(2)} vx=${s.vx.toFixed(1)}`:'hit', 'taken', Math.round(p.player.stats.taken));
}
