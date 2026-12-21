import * as T from './vendor/three.module.js';
import {group,box,ball,cyl,rod,panel,bake,batch} from './shapes.js';
import {crest} from './world.js';

const steel=0x9baabb, shine=0xe2e7eb, iron=0x46556b, dark=0x202539, red=0xd52436,
  scarlet=0xff3c36, wine=0x872033, gold=0xffb736, leather=0x593329,wood=0x995635;
const white=0xeaf4ff,blue=0x1956cf,black=0x13233b,gray=0x40536b,cyan=0x46fbff;
const sides=[-1,1];

function helmet(p,knight) {
  cyl(p,iron,0,1.58,0,.296,.264,.407,10);
  ball(p,steel,0,1.784,0,.326,.274,.308);
  cyl(p,steel,0,1.61,0,.317,.28,.26,10);
  box(p,dark,0,1.684,.249,.518,.139,.118,.046);
  box(p,shine,0,1.692,.312,.055,.194,.038,.01);
  cyl(p,shine,0,1.782,0,.333,.346,.057,10);
  for(const k of sides) {
    box(p,iron,k*.113,1.53,.264,.021,.11,.025);
    box(p,iron,k*.17,1.55,.247,.02,.104,.023);
    ball(p,gold,k*.305,1.658,0,.05);
  }
  cyl(p,gold,0,2.028,0,.086,.116,.13);
  ball(p,scarlet,0,2.15,-.094,.121,.166,.245).rotation.x=.29;
  ball(p,red,0,2.069,-.297,.115,.126,.208).rotation.x=-.67;
  if(knight) {
    ball(p,red,0,2.03,-.438,.135,.18,.274).rotation.x=-.92;
    cyl(p,gold,0,1.823,0,.322,.336,.054,10);
    for(const k of sides)rod(p,gold,[k*.249,1.76,.05],[k*.43,2.04,-.055],.086,.016);
  }
}
function torso(p,archer,knight) {
  cyl(p,red,0,.837,0,.29,.394,.416,8);
  cyl(p,gold,0,.64,0,.395,.39,.05);
  box(p,archer?wine:iron,0,1.178,0,.638,.573,.425,.105);
  box(p,red,0,1.145,.203,.4,.532,.056,.022);
  crest(p,0,1.227,.237,.39);
  cyl(p,leather,0,.951,0,.358,.354,.126);
  box(p,gold,0,.94,.329,.14,.105,.043,.017);
  for(const k of sides) {
    ball(p,archer?leather:steel,k*.359,1.343,0,.226,.208,.255);
    cyl(p,archer?wood:knight?gold:shine,k*.375,1.286,0,.218,.225,.057);
  }
  if(!archer) {
    helmet(p,knight);
    box(p,red,0,1.066,-.32,.695,.86,.115,.046).rotation.x=knight ? .59:.26;
  } else {
    ball(p,wine,0,1.668,-.033,.362,.374,.358);
    ball(p,red,0,1.752,.034,.353,.309,.331);
    box(p,leather,0,1.609,.236,.433,.366,.18,.075);
    box(p,0xf8b072,0,1.643,.304,.376,.232,.131,.05);
    for(const k of sides) box(p,dark,k*.093,1.662,.372,.043,.059,.019);
    cyl(p,red,0,1.49,.032,.322,.35,.127);
    rod(p,leather,[-.17,.89,-.24],[.366,1.75,-.33],.133);
    for(let i=0;i<3;i++)rod(p,shine,[.31,1.57,-.33],[.41+i*.1,1.941,-.33],.028);
    rod(p,leather,[-.345,1.332,0],[-.424,1.144,.59],.111);
    rod(p,leather,[.32,1.33,0],[.104,1.501,.35],.115);
    const bow=group(p,-.41,1.184,.618);
    bow.rotation.z=-.32;
    for(const k of sides) {
      rod(bow,wood,[0,0,0],[0,k*.46,-.049],.046);
      rod(bow,gold,[0,k*.46,-.049],[0,k*.77,-.331],.043,.025);
      rod(bow,shine,[0,k*.77,-.331],[.443,.182,-.382],.009);
    }
    rod(bow,wood,[.387,.164,-.33],[-.261,-.053,.55],.022);
    rod(bow,iron,[-.261,-.053,.55],[-.335,-.07,.67],.067,0);
  }
}
function shield(p,knight) {
  rod(p,iron,[-.382,1.28,0],[-.403,1.043,.415],.147);
  const s=group(p,-.352,1.038,.439);
  s.rotation.y=-.19;
  s.rotation.x=-.12;
  if(knight)s.scale.setScalar(.84);
  for(const [scale,z,c] of [[1,0,iron],[.98,.032,gold],[.862,.055,red]]) {
    const a=group(s,0,0,z);
    a.scale.setScalar(scale);
    panel(a,c,[[-.4,.441,0],[-.35,-.134,0],[0,-.563,0],[.35,-.134,0],[.4,.441,0],[0,.513,0]]);
  }
  crest(s,0,.088,.075,.765);
  for(const k of sides)ball(s,shine,k*.316,.376,.073,.029);
}
function sword(p,knight) {
  rod(p,iron,[0,0,0],[.064,-.296,.09],.138);
  rod(p,steel,[.064,-.296,.09],[.08,-.253,.415],.136,.095);
  ball(p,leather,.08,-.232,.41,.132);
  const blade=group(p,.08,-.226,.416);
  blade.rotation.x=knight?1.19:.49;
  blade.rotation.z=knight?-.26:-.28;
  if(knight) {
    cyl(blade,wood,0,.682,0,.048,.062,2.8);
    cyl(blade,steel,0,2.26,0,0,.119,.616);
    cyl(blade,gold,0,1.898,0,.076,.076,.106);
    for(const k of sides) panel(blade,red,[[0,1.88,0],[k*.52,1.29,0],[0,1.489,0]]);
  } else {
    cyl(blade,leather,0,.025,0,.05,.05,.46);
    box(blade,gold,0,.218,0,.436,.073,.113,.023);
    box(blade,shine,0,.65,0,.166,.835,.081,.027);
    cyl(blade,shine,0,1.153,0,0,.103,.209,4);
    box(blade,steel,0,.659,.044,.032,.8,.009);
    ball(blade,gold,0,-.206,0,.066);
  }
}
function horse(p) {
  const coat=0x914328,mane=0x392533;
  ball(p,coat,0,1.171,0,.52,.531,1.083);
  ball(p,0xa7542e,0,1.213,.604,.49,.535,.467);
  ball(p,mane,0,1.061,-1.056,.204,.529,.181).rotation.x=.52;
  box(p,red,0,1.359,-.073,1.02,.436,1.12,.13);
  box(p,gold,0,1.19,-.074,1.025,.085,1.136,.036);
  box(p,leather,0,1.6,-.073,.884,.254,.85,.085);
  rod(p,coat,[0,1.185,.575],[0,2.009,.987],.409,.283);
  rod(p,mane,[0,1.512,.426],[0,2.25,.9],.171,.146);
  ball(p,coat,0,2.081,1.061,.339,.365,.399);
  box(p,0xb76842,0,1.884,1.324,.441,.434,.608,.131).rotation.x=.47;
  box(p,0x4d3031,0,1.754,1.526,.449,.264,.241,.086).rotation.x=.47;
  box(p,leather,0,1.864,1.425,.473,.097,.389,.044).rotation.x=.48;
  box(p,steel,0,2.159,1.286,.417,.307,.203,.079).rotation.x=.58;
  box(p,gold,0,2.137,1.395,.109,.319,.055,.023).rotation.x=.58;
  for(const k of sides) {
    rod(p,coat,[k*.187,2.24,1.031],[k*.244,2.564,.967],.111,.017);
    ball(p,dark,k*.267,2.079,1.261,.056,.075,.062);
    ball(p,shine,k*.271,2.112,1.311,.016);
    ball(p,0x271829,k*.127,1.786,1.659,.043,.028,.02);
    rod(p,leather,[k*.251,1.917,1.271],[k*.211,1.83,1.557],.036);
    ball(p,gold,k*.289,1.934,1.179,.072);
    rod(p,leather,[k*.277,1.909,1.188],[k*.407,1.768,.124],.026);
    rod(p,gold,[k*.431,1.375,.762],[0,1.084,1.065],.048);
  }
  ball(p,red,0,1.104,1.077,.129);
}
function cannon(p) {
  for(const k of sides) {
    box(p,wood,k*.34,.563,-.175,.199,.336,2.131,.037).rotation.x=-.25;
    for(let j=-1;j<=1;j++)box(p,iron,k*.34,.57+j*.183,-.175+j*.703,.21,.362,.106).rotation.x=-.25;
  }
  rod(p,iron,[-.862,.545,0],[.862,.545,0],.102);
  const gun=group(p,0,1.035,.24);
  gun.rotation.x=Math.PI/2-.158;
  cyl(gun,iron,0,0,0,.293,.412,1.972,12);
  for(const j of [-.826,-.348,.658,.95])cyl(gun,j===-.348?red:steel,0,j,0,.377-j*.057,.377-j*.057,.126,12);
  cyl(gun,dark,0,1.016,0,.254,.254,.03,12);
  ball(p,iron,0,.853,-.658,.41);
  for(const k of sides) {
    rod(p,leather,[k*.362,.648,.78],[k*.937,.976,1.424],.043);
    const crew=group(p,k*.969,-.003,1.333);
    crew.scale.setScalar(.72);
    torso(crew,false,false);
    for(const i of sides){
      rod(crew,iron,[i*.19,.78,0],[i*.222,.066,.09],.141);
      rod(crew,leather,[i*.338,1.35,0],[i*.4,.912,.139],.12);
    }
  }
}
function wheel(p) {
  cyl(p,wood,0,0,0,.545,.545,.154,12).rotation.z=Math.PI/2;
  cyl(p,iron,0,0,0,.575,.575,.122,12).rotation.z=Math.PI/2;
  for(let i=0;i<5;i++)box(p,leather,0,0,0,.184,.085,1.023).rotation.x=i*.628;
  cyl(p,gold,0,0,0,.123,.123,.235).rotation.z=Math.PI/2;
}

// Each articulated part has a single instance buffer shared by all units of its type.
export function army(scene) {
  const models={},batches=[];
  for(const type of ['guard','archer','knight','cannon','arrow','ball']) {
    const parts=models[type]=[];
    const knight=type==='knight', archer=type==='archer';
    function part(x,y,z,build,motion) {
      const pivot=group(null,x,y,z);
      build(pivot);
      const draw=batch(scene,bake(pivot).geometry,undefined,128);
      pivot.clear();
      parts.push({pivot,draw,motion});
      batches.push(draw);
    }
    if(type==='arrow') {
      part(0,0,0,p=>{
        rod(p,wood,[0,0,-.54],[0,0,.47],.026);
        rod(p,iron,[0,0,.392],[0,0,.611],.077,0);
        box(p,scarlet,0,0,-.446,.032,.122,.29);
        box(p,scarlet,0,0,-.446,.12,.035,.291);
      });
    } else if(type==='ball')part(0,0,0,p=>ball(p,dark,0,0,0,.274,.274,.274,1));
    else if(type==='cannon') {
      part(0,0,0,cannon);
      for(const k of sides)part(k*.689,.558,0,wheel,(p,f)=>p.rotation.x=f*.36);
    } else {
      const lift=knight ? .884:0;
      part(0,lift,0,p=>{
        torso(p,archer,knight);
        if(!archer)shield(p,knight);
        if(knight) {
          for(const k of sides) {
            rod(p,iron,[k*.243,.871,0],[k*.551,.608,.15],.158);
            rod(p,steel,[k*.551,.608,.15],[k*.549,.193,.101],.127);
            box(p,leather,k*.55,.16,.196,.249,.193,.36,.052);
          }
          const mount=group(p,0,-lift,.14);
          horse(mount);
        }
      });
      if(!archer)part(.387,1.337+lift,0,p=>sword(p,knight),(p,f,a)=>p.rotation.x=a*1.83-.16+Math.cos(f)*.064);
      for(const k of sides) {
        if(knight) for(const j of sides)part(k*.272,1.166,j*.594+.14,p=>{
          rod(p,0x914328,[0,0,0],[0,-.574,j*.118],.188,.123);
          rod(p,leather,[0,-.574,j*.118],[0,-1.008,0],.118,.087);
          box(p,dark,0,-1.047,.04,.217,.188,.304,.045);
        },(p,f,a,moving)=>p.rotation.x=Math.sin(f+k*.785+j*1.43)*.693*moving);
        else part(k*.176,.736,0,p=>{
          cyl(p,iron,0,-.192,0,.14,.118,.387);
          cyl(p,archer?leather:steel,0,-.476,0,.13,.109,.326);
          box(p,leather,0,-.63,.067,.266,.222,.384,.044);
        },(p,f,a,moving)=>p.rotation.x=k*Math.sin(f)*.578*moving);
      }
    }
  }
  const root=group(),m=new T.Matrix4(),color=new T.Color();
  return {
    begin(){for(const b of batches)b.count=0},
    add(e){
      root.position.set(e.x,e.y,e.z);
      root.rotation.set(e.pitch||0,e.yaw,e.fall||0,'YXZ');
      root.scale.setScalar(e.size||1);
      root.updateMatrix();
      color.setScalar(e.flash>0?4.7:1);
      for(const {pivot,draw,motion} of models[e.type]){
        if(draw.count===128)continue;
        motion?.(pivot,e.phase,e.swing,e.moving);
        pivot.updateMatrix();
        draw.setMatrixAt(draw.count,m.multiplyMatrices(root.matrix,pivot.matrix));
        draw.setColorAt(draw.count++,color);
      }
    },
    end(){
      for(const b of batches)if(b.count){
        b.instanceMatrix.needsUpdate=true;
        b.instanceColor.needsUpdate=true;
      }
    }
  };
}

export function android(scene) {
  const root=group(scene),legs=[],body=group(root);
  for(const k of sides) {
    const leg=group(root,k*.208,.855,0);
    cyl(leg,black,0,-.311,0,.165,.143,.557);
    box(leg,white,0,-.199,0,.317,.326,.347,.076);
    box(leg,white,0,-.582,0,.336,.399,.348,.084);
    box(leg,blue,0,-.524,.165,.247,.182,.069,.03);
    box(leg,black,0,-.759,.068,.354,.191,.513,.053);
    bake(leg);
    legs.push(leg);
    ball(body,black,k*.403,1.391,0,.218);
    box(body,white,k*.478,1.42,0,.39,.387,.534,.097);
    box(body,blue,k*.48,1.467,0,.406,.147,.544,.049);
    rod(body,gray,[k*.456,1.323,0],[k*.497,1.009,.249],.157);
    rod(body,white,[k*.497,1.009,.249],[.297+k*.164,1.305,.553-k*.172],.181,.146);
    ball(body,black,.297+k*.164,1.305,.553-k*.172,.147);
  }
  box(body,black,0,1.087,0,.592,.663,.418,.109);
  box(body,white,0,1.337,0,.821,.549,.565,.128);
  box(body,blue,0,1.408,.205,.549,.276,.219,.061);
  box(body,gray,0,1.356,-.32,.588,.61,.251,.07);
  for(const k of sides) {
    box(body,white,k*.219,1.368,-.388,.163,.55,.212,.043);
    box(body,cyan,k*.219,1.47,-.507,.1,.153,.023,.01);
    cyl(body,blue,k*.338,1.858,0,.154,.154,.118,10).rotation.z=Math.PI/2;
  }
  box(body,black,0,1.353,-.464,.192,.427,.051,.016);
  for(let i=0;i<3;i++)box(body,cyan,0,1.266+i*.109,-.496,.122,.068,.027,.009);
  for(const k of sides) {
    box(body,gray,k*.221,1.252,-.5,.096,.153,.034,.01);
    for(let i=0;i<3;i++)box(body,black,k*.221,1.203+i*.046,-.521,.077,.016,.014);
    box(body,blue,k*.218,1.57,-.436,.154,.072,.121,.018);
    box(body,gray,k*.49,1.319,-.242,.167,.076,.042,.018);
  }
  box(body,white,0,1.878,0,.694,.59,.644,.16);
  box(body,blue,0,1.967,-.015,.176,.432,.649,.053);
  box(body,black,0,1.878,.207,.66,.33,.369,.112);
  box(body,cyan,0,1.876,.389,.483,.076,.036,.015);
  cyl(body,gray,-.306,2.154,-.131,.026,.044,.435);
  ball(body,cyan,-.306,2.377,-.131,.04);
  box(body,gray,0,1.793,-.309,.38,.104,.054,.019);
  box(body,cyan,0,1.795,-.342,.193,.023,.011);
  for(const k of sides)box(body,blue,k*.241,1.977,-.31,.075,.056,.042,.013);
  box(body,black,.396,1.359,.712,.272,.265,1.034,.043);
  box(body,white,.396,1.419,.648,.337,.278,.767,.068);
  box(body,blue,.396,1.424,.891,.345,.284,.157,.044);
  cyl(body,cyan,.396,1.364,1.241,.072,.072,.03).rotation.x=Math.PI/2;
  bake(body);
  return {root,legs,body};
}
export function dataCenter(scene) {
  const p=group(scene,0,-.38,7);
  box(p,black,0,.429,0,4.892,.921,3.98,.257);
  box(p,white,0,1.772,0,4.706,3.006,3.827,.41);
  box(p,blue,0,1.287,0,4.749,.518,3.866,.048);
  for(const k of sides) {
    box(p,gray,0,2.948,k*1.82,2.644,.304,.299,.096);
    box(p,blue,0,2.924,k*1.985,2.182,.147,.036,.014);
    box(p,cyan,0,2.929,k*2.012,.685,.061,.025,.009);
    box(p,gray,0,1.582,k*1.913,1.595,2.38,.356,.141);
    box(p,black,0,1.622,k*2.064,1.31,2.13,.155,.063);
    for(const j of sides) {
      box(p,white,j*1.769,1.733,k*1.737,.604,2.795,.605,.158);
      box(p,blue,j*1.769,1.29,k*1.737,.622,.525,.623,.048);
      for(let i=0;i<4;i++)box(p,gray,j*1.764,1.805+i*.113,k*2.043,.327,.051,.069,.017);
      box(p,cyan,j*1.766,2.538,k*2.043,.344,.134,.067,.02);
    }
    for(let i=0;i<3;i++)box(p,cyan,0,1.51+i*.237,k*2.153,.842,.075,.062,.013);
  }
  box(p,blue,0,3.235,0,3.506,.297,2.766,.14);
  box(p,black,0,3.41,0,2.365,.24,2.196,.091);
  for(let i=-2;i<=2;i++)for(const k of sides) {
    box(p,cyan,k*1.224,3.493,i*.393,.367,.116,.138);
    box(p,cyan,i*.393,3.493,k*1.105,.138,.116,.365);
  }
  bake(p);
  const chip=box(p,new T.MeshBasicMaterial({color:0x58ffff}),0,3.673,0,1.861,.476,1.783,.143);
  const aura=new T.Mesh(new T.BoxGeometry(2.114,.667,1.98),new T.MeshBasicMaterial({color:0x32ffff,transparent:true,depthWrite:false,opacity:.23,blending:T.AdditiveBlending}));
  aura.position.copy(chip.position);
  p.add(aura);
  return chip;
}
