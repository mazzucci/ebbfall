"""Build in game coordinates (Y up, front +Z). A part is a rigid animation pivot."""
import bpy,bmesh,sys,os,random
from math import *
from mathutils import Vector as V, Matrix
from mathutils.bvhtree import BVHTree
from collections import defaultdict
from pathlib import Path
import numpy as np

source=Path(__file__).parent
out=Path(os.environ.get('FPS_MODELS','public/lab/fps-real/models')).resolve()
out.mkdir(parents=True,exist_ok=True)
sides=(-1,1)
white='paint:d6dddb'
blue='paint:2058a6'
dark='carbon:202930'
black='carbon:0c1116'
alloy='metal:606b75'
steel='steel:acb3b6'
silver='steel:d6dcdf'
gold='steel:e4af55'
brass='metal:b88a42'
orange='paint:f78527'
ice='light:59fcff'
red='cloth:ac1420'
wine='cloth:580f1b'
trim='cloth:ffc566'
leather='hide:562b1c'
wood='wood:b68c62'
glass='glass:37657b'
stone='blocks:d6d1bf'
slate='slate:b2b1ad'
gunmetal='metal:343f48'
def to_bl(v):return (v[0],-v[2],v[1])
def part(name='body',p=(0,0,0)):
    global joint
    joint=name
    origins[name]=V(p)
def add(c,vs,fs,b=0,smooth=False,sub=0):
    bm=bmesh.new()
    pts=[bm.verts.new(v) for v in vs]
    for f in fs:bm.faces.new([pts[i] for i in f])
    if not smooth=='sheet':bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces))
    if sub:
        # Catmull-Clark on the continuous garment or shell before edge finishing.
        mesh=bpy.data.meshes.new('cage')
        bm.to_mesh(mesh)
        obj=bpy.data.objects.new('cage',mesh)
        bpy.context.collection.objects.link(obj)
        obj.modifiers.new('surface','SUBSURF').levels=sub
        deps=bpy.context.evaluated_depsgraph_get()
        bm.clear()
        bm.from_object(obj,deps)
        bpy.data.objects.remove(obj,do_unlink=True)
        bpy.data.meshes.remove(mesh)
    if b:
        es=[e for e in bm.edges if e.is_manifold and e.calc_face_angle()>.48]
        if es:bmesh.ops.bevel(bm,geom=es,offset=b,segments=4 if detail else 2,affect='EDGES',clamp_overlap=True)
    bm.normal_update()
    bm.verts.index_update()
    vertices,faces,colors,materials,creases=parts[joint]
    base=len(vertices)
    typ,col=c.split(':')
    rgb=[(int(col[j:j+2],16)/255)**2.2 for j in (0,2,4)]
    for v in bm.verts:
        vertices.append(to_bl(v.co))
        curve=max([1-v.normal.dot(f.normal) for f in v.link_faces]+[0])
        # Bright exposed rolled edges, reduced on the broad planar surfaces.
        wear=min(.28,curve*1.3)*random.uniform(.22,1) if typ in ('paint','metal','steel','carbon') else 0
        colors.append([x*(1-wear)+wear*.72 for x in rgb])
    for f in bm.faces:
        faces.append([base+v.index for v in f.verts])
        materials.append(typ)
    for e in bm.edges:
        if e.is_manifold and e.calc_face_angle()>(.87 if smooth else .57):
            creases.add(tuple(sorted(base+v.index for v in e.verts)))
    bm.free()

def loft(c,rings,b=0,sub=0,closed=True):
    n=len(rings[0])
    faces=[(i*n+j,i*n+(j+1)%n,(i+1)*n+(j+1)%n,(i+1)*n+j) for i in range(len(rings)-1) for j in range(n)]
    if closed:faces.extend([list(reversed(range(n))),list(range((len(rings)-1)*n,len(rings)*n))])
    add(c,sum(rings,[]),faces,b,True,sub)
def angles(n):return [i*tau/n for i in range(n)]
def shell(c,rows,n=24,b=0,sub=0):
    # y, half width, half depth, centre Z, optional centre X
    loft(c,[[(row[1]*cos(a)+(row[4] if len(row)>4 else 0),row[0],row[2]*sin(a)+row[3]) for a in angles(n)] for row in rows],b,sub)
def box(c,x,y,z,w,h,d,b=0,ax=0,ay=0,az=0):
    m=Matrix.Rotation(ay,3,'Y')@Matrix.Rotation(ax,3,'X')@Matrix.Rotation(az,3,'Z')
    loft(c,[[V((x,y,z))+m@V((i*w/2,j*h/2,k*d/2)) for i,j in [(-1,-1),(-1,1),(1,1),(1,-1)]] for k in sides],b)
def profile(c,x,w,points,b=.002):
    loft(c,[[(x+i*w/2,y,z) for z,y in points] for i in sides],b)
def face(c,z,d,points,b=.002):
    loft(c,[[(x,y,z+i*d/2) for x,y in points] for i in sides],b)
def rod(c,a,b,r,t=None,n=16,bev=0):
    a,b=V(a),V(b)
    t=r if t is None else t
    q=(b-a).to_track_quat('Z','Y')
    loft(c,[[p+q@V((cos(v)*s,sin(v)*s,0)) for v in angles(n)] for p,s in [(a,r),(b,max(.0001,t))]],bev)
def ball(c,x,y,z,w,h=None,d=None,ax=0,n=20):
    m=Matrix.Rotation(ax,3,'X')
    loft(c,[[V((x,y,z))+m@V((cos(a)*w*cos(t),(h or w)*sin(t),(d or w)*sin(a)*cos(t))) for a in angles(n)] for t in np.linspace(-1.56,1.56,n//2+1)])
def loop(c,pos,r,t,axis='Z',n=36):
    m=V(dict(X=(1,0,0),Y=(0,1,0),Z=(0,0,1))[axis]).to_track_quat('Z','Y')
    rings=[[V(pos)+m@V((cos(a)*(r+t*cos(v)),sin(a)*(r+t*cos(v)),t*sin(v))) for v in angles(8)] for a in angles(n)]
    loft(c,rings+[rings[0]],closed=False)
def tube(c,pts,r,n=10):
    pts=list(map(V,pts)); rings=[]
    for j,p in enumerate(pts):
        q=(pts[min(len(pts)-1,j+1)]-pts[max(0,j-1)]).to_track_quat('Z','Y')
        rings.append([p+q@V((r*cos(a),r*sin(a),0)) for a in angles(n)])
    loft(c,rings)
def label(c,string,pos,size,normal='Z'):
    font=bpy.data.curves.new('print','FONT')
    font.body=string
    font.font=bold
    font.size=size
    font.align_x='CENTER'
    font.align_y='CENTER'
    font.resolution_u=3
    o=bpy.data.objects.new('print',font)
    bpy.context.collection.objects.link(o)
    m=bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    def point(v):
        x,y,_=v.co
        return V(pos)+V({'Z':(x,y,0),'-Z':(-x,y,0),'-X':(0,y,x),'X':(0,y,-x),'Y':(x,0,-y)}[normal])
    add(c,[point(v) for v in m.vertices],[list(f.vertices) for f in m.polygons],0,'sheet')
    bpy.data.objects.remove(o,do_unlink=True)
    bpy.data.meshes.remove(m)
    bpy.data.curves.remove(font)
def crest(x,y,z,s,c=trim):
    face(c,z,.022*s,[(x+a*s,y+b*s) for a,b in [(-.33,.17),(-.16,.025),(0,.26),(.16,.025),(.33,.17),(.255,-.105),(-.255,-.105)]],.005*s)
    box(c,x,y-.168*s,z,.49*s,.055*s,.024*s)
    box(c,x,y-.27*s,z,.083*s,.083*s,.023*s,az=pi/4)

def export(name):
    # Trace local occlusion in bind pose, including contact between separate parts.
    vertices=[];faces=[]
    for vs,fs,*_ in parts.values():
        faces.extend([[i+len(vertices) for i in f] for f in fs])
        vertices.extend(vs)
    print(name,len(vertices),'vertices',flush=True)
    tree=BVHTree.FromPolygons(vertices,faces)
    radius={'castle':1.65,'rifle':.082,'center':.36}.get(name,.18)
    rays=[V((cos(i*2.4)*sqrt(1-z*z),sin(i*2.4)*sqrt(1-z*z),z)) for i,z in enumerate(np.linspace(.12,.98,12 if detail else 7))]
    for joint,(vs,fs,colors,types,creases) in parts.items():
        mesh=bpy.data.meshes.new(joint)
        mesh.from_pydata(vs,[],fs,shade_flat=False)
        obj=bpy.data.objects.new(joint,mesh)
        bpy.context.collection.objects.link(obj)
        slots=list(dict.fromkeys(types))
        for typ in slots:mesh.materials.append(bpy.data.materials.get(typ) or bpy.data.materials.new(typ))
        uv=mesh.uv_layers.new(name='grain')
        print('UVs',joint,flush=True)
        coords=[]
        for f,typ in zip(mesh.polygons,types):

            axis=max(range(3),key=lambda i:abs(f.normal[i]))
            u,v=[(1,2),(0,2),(0,1)][axis]
            scale={'blocks':.19,'slate':.23,'wood':.54,'hide':2,'cloth':1.65,'paint':1.14}.get(typ,1.75)
            for j in f.loop_indices:
                p=vs[mesh.loops[j].vertex_index]
                coords.extend((scale*p[u],scale*p[v]))
        uv.uv.foreach_set('vector',coords)
        mesh.polygons.foreach_set('material_index',[slots.index(t) for t in types])
        sharp=mesh.attributes.get('sharp_edge') or mesh.attributes.new('sharp_edge','BOOLEAN','EDGE')
        sharp.data.foreach_set('value',[e.key in creases for e in mesh.edges])
        mesh.update()
        attr=mesh.color_attributes.new(name='Finish',type='FLOAT_COLOR',domain='POINT')
        print('Baking',flush=True)
        values=[]
        for v,rgb in zip(mesh.vertices,colors):
            n=v.normal
            q=n.to_track_quat('Z','Y')
            p=v.co+n*(radius*.009)
            shade=0
            for ray in rays:
                d=tree.ray_cast(p,q@ray,radius)[3]
                if d:shade+=1-d/radius
            ao=max(.23,1-1.14*shade/len(rays))
            values.extend((*[x*ao for x in rgb],1))
        attr.data.foreach_set('color',values)
        obj.location=to_bl(origins[joint])
        mesh.transform(Matrix.Translation(-obj.location))
    bpy.ops.export_scene.gltf(filepath=str(out/(name+'.glb')),export_format='GLB',export_vertex_color='ACTIVE',export_animations=False,export_yup=True,export_cameras=False)
    assert (out/(name+'.glb')).stat().st_size<24000000
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)

bpy.ops.wm.read_factory_settings(use_empty=True)
bold=bpy.data.fonts.load('/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf')
for file in ['equipment','kingdom','architecture']:
    path=source/(file+'.py')
    if path.exists():exec(compile(path.read_text(),str(path),'exec'))
for name in sys.argv[sys.argv.index('--')+1:] or ['rifle','android','guard','archer','knight','center','castle','banner']:
    parts=defaultdict(lambda:([],[],[],[],set()))
    origins={}
    detail=name in ('rifle','android','center')
    random.seed(312)
    part()
    globals()[name]()
    export(name)

# In the headless lab PulseAudio can hang at Blender shutdown. The CLI has already
# closed every GLB synchronously and checked its size. Only skip teardown here.
if bpy.app.background and os.environ.get('FPS_BATCH')=='1':
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)
