def center():
    box(gunmetal,0,.14,0,4.84,.89,3.92,.19)
    box(black,0,1.42,0,4.51,2.54,3.65,.16)
    box(white,0,2.662,0,4.77,.386,3.891,.121)
    box(dark,0,2.862,0,4.24,.112,3.35,.038)
    for k in sides:
        # Recessed double blast doors, light traps and a lintel
        box(alloy,0,1.252,k*1.85,1.699,2.512,.29,.112)
        box(black,0,1.202,k*1.976,1.487,2.361,.184,.065)
        for j in sides:
            x=j*.354
            box(gunmetal,x,1.181,k*2.061,.685,2.207,.097,.039)
            box(blue,x,1.014,k*2.115,.68,.166,.037,.012)
            box(glass,x,1.75,k*2.115,.515,.674,.044,.022)
            for h in [.424,.62,1.221,2.19]:box(black,x,h,k*2.112,.576,.015,.019)
            box(ice,j*.064,1.22,k*2.125,.017,1.989,.018,.004)
            for i in range(3):box(ice,x,1.82+.079*i,k*2.14,.393,.013,.017)
            x=j*1.246
            box(white,x,1.42,k*1.817,.785,2.417,.174,.048)
            box(blue,x,1.014,k*1.914,.804,.174,.067,.013)
            box(black,x,1.755,k*1.909,.574,.962,.07,.035)
            for i in range(13):box(alloy,x,1.357+.066*i,k*1.959,.524,.027,.077,.008,ax=k*.32)
            box(dark,x,.535,k*1.904,.608,.461,.044,.016)
            for i in range(4):box(orange,x-.222+i*.141,.54,k*1.929,.069,.181,.009,az=-.5)
            x=j*1.974
            box(white,x,1.382,k*1.659,.658,2.861,.687,.116)
            box(blue,x,1.017,k*1.666,.672,.191,.688,.047)
            box(dark,x,2.322,k*1.999,.402,.248,.065,.027)
            box(ice,x,2.322,k*2.035,.334,.065,.023,.009)
            for y in [.36,1.247,2.065,2.655]:
                for sign in sides:rod(alloy,(x+.174*sign,y,k*1.995),(x+.174*sign,y,k*2.026),.029,n=6,bev=.004)
            label(dark,'07',(x,1.71,k*2.005),.339,'Z' if k>0 else '-Z')
        box(dark,0,2.636,k*1.937,2.487,.319,.161,.041)
        label(white,'E X P E D I T I O N    /    D A T A',(0,2.64,k*2.021),.137,'Z' if k>0 else '-Z')
        box(ice,0,2.448,k*2.006,1.402,.036,.061,.012)
        # Armored sill, intercom and weather hood.
        box(gunmetal,0,.113,k*2.209,1.892,.229,.568,.046)
        for j in range(14):
            box(alloy,(j-6.5)*.118,.231,k*2.286,.071,.012,.372,.004)
        box(white,0,2.827,k*2.019,2.828,.138,.462,.042)
        for j in sides:
            box(blue,j*1.226,2.829,k*2.243,.159,.122,.033,.009)
            box(alloy,j*.753,1.556,k*2.072,.113,.48,.083,.016)
            for h in [1.41,1.71]:box(black,j*.753,h,k*2.126,.088,.021,.041,.005)
        box(dark,-.524,1.335,k*2.139,.164,.241,.064,.013)
        box(ice,-.524,1.396,k*2.173,.121,.054,.009)
        for i in range(3):
            for j in range(3):box(alloy,-.567+i*.042,1.253+j*.036,k*2.175,.031,.024,.012,.003)
        # Exposed server bays and smoked glazing
        for i in range(4):
            z=-.96+i*.64
            box(white,k*2.284,.533,z,.172,.882,.625,.033)
            box(blue,k*2.328,1.014,z,.105,.181,.628,.014)
            box(glass,k*2.344,1.764,z,.026,1.22,.586,.01)
            for j in range(9):
                box(gunmetal,k*2.286,1.214+j*.13,z,.092,.109,.507,.009)
                box(ice,k*2.337,1.214+j*.13,z-.143,.011,.017,.104)
            box(white,k*2.371,1.791,z-.318,.083,1.415,.062,.012)
        for j in sides:
            x=k*1.555; z=j*.709
            box(alloy,x,2.934,z,.897,.168,1.361,.048)
            for i in range(12):box(black,x,3.018,z-.566+i*.101,.744,.066,.059,.012,ax=.33)
        for i in range(11):
            p=(i-5)*.189
            for x,z in [(k*1.111,p),(p,k*1.076)]:
                box(brass,x,3.067,z,.156,.097,.156,.018)
                box(ice,x,3.127,z,.078,.032,.078,.006)
    box(blue,0,2.993,0,2.42,.228,2.369,.075)
    box(black,0,3.122,0,2.094,.161,2.057,.063)
    box('core:41ffff',0,3.341,0,1.822,.379,1.786,.07)
    for k in sides:
        for j in sides:
            box(gunmetal,k*.879,3.366,j*.862,.137,.385,.131,.019)
        for i in range(-6,7):
            box(blue,i*.128,3.272,k*.899,.032,.177,.028,.006)
            box(brass,i*.128,3.22,k*.952,.058,.066,.115,.009)
        box(dark,0,3.472,k*.896,1.728,.033,.027,.005)
        box('core:21ffff',0,3.358,k*.922,1.696,.179,.019,.008)
    box(alloy,0,3.531,0,1.847,.048,1.802,.016)
    for j in range(4):box(ice,0,3.558,j*.344-.516,1.326,.012,.038)

def banner():
    rod(wood,(0,-.33,0),(0,4.124,0),.057,.038,20,.005)
    rod(gold,(0,4,0),(0,4.354,0),.089,.004,10)
    rod(wood,(-.858,3.845,0),(.858,3.845,0),.042)
    for k in sides:ball(brass,.861*k,3.845,0,.071)
    def flagpoint(u,v):
        return (u*.68+.17*v*v,3.828-v*(1.655+.315*abs(u)**3),.094+(.054+.146*v)*sin(u*6+v*2)+.037*sin(u*13-v))
    for c,a,b in [(red,-1,1),(trim,-.937,-.896),(trim,.896,.937)]:
        n=48 if c==red else 3
        vs=[flagpoint(a+(b-a)*i/n,j/21) for j in range(22) for i in range(n+1)]
        if c==trim:vs=[(x,y,z+.004) for x,y,z in vs]
        add(c,vs,[(j,j+1,j+n+2,j+n+1) for j in range(21*(n+1)) if j%(n+1)<n],smooth='sheet')
    crest(.039,3.011,.291,1.14)
    for i in range(7):loop(brass,((i-3)*.21,3.846,.032),.081,.011,'X',16)

def castle():
    def tower(x,z,h,r,cap=True):
        def band(y,w,s,d,c=stone):rod(c,(x,y,z),(x,y+d,z),r*w,r*s,32,.025)
        band(-6,1.16,.96,h+6)
        for y,w,s,d in [(h*.33,1.14,1.12,.24),(h-1.31,.986,1.15,.61),(h-.7,1.15,1.15,.754),(h-.09,1.19,1.19,.2)]:band(y,w,s,d)
        for a in angles(14):
            u,v=sin(a),cos(a)
            if not cap:box(stone,x+u*r,h+.49,z+v*r,.51,.88,.48,.024,ay=a)
            box(slate,x+u*r*1.035,h-1.051,z+v*r*1.035,.31,.861,.38,.035,ay=a)
            if round(a*14/tau)%2:continue
            for y in (h-2.6,h-5.45):
                box(black,x+u*r*1.014,y,z+v*r*1.014,.227,1.018,.14,.016,ay=a)
                box(stone,x+u*r*1.035,y-.535,z+v*r*1.035,.53,.163,.231,.013,ay=a)
        if cap:
            top=h+2.21*r
            band(h,1.34,1.024,.35*r,slate)
            band(h+.34*r,1.05,.029,1.87*r,slate)
            rod(brass,(x,top,z),(x,top+1.786,z),.077,.034)
            face(red,z,.035,[(x,top+1.51),(x+1.253,top+1.431),(x+2.533,top+1.563),(x+1.857,top+1.048),(x+2.316,top+.73),(x,top+.61)])
    box(stone,0,-.177,0,28,10.55,3.94,.083)
    box(stone,-1.72,4,-4.37,11.1,12.86,7.456,.145)
    for x in range(-13,14):
        box(stone,x,5.477,1.754,.576,.893,.656,.029)
        box(stone,x,10.783,-.832,.614,.94,.56,.025) if -6<=x<=3 else None
        if x%2:box(black,x,8.379,-.587,.43,1.842,.248,.043)
    for args in [(-13,.46,7.12,2.06),(-8,-2,9.3,1.75,False),(-5,-4,13.61,2.41),(-1,-5.7,15.66,2.25),(3,-2,11.34,1.862),(8,-.9,8.31,1.972,False),(13,.65,9.027,2.16),(-2.926,2,7.11,1.619,False),(2.926,2,7.11,1.619,False)]:tower(*args)
    face(black,2,.248,[(-1.546,-1),(1.546,-1)]+[(1.546*cos(a),2.826+1.546*sin(a)) for a in np.linspace(0,pi,24)])
    for i in range(15):
        a=pi*(i+.5)/15
        box(stone,1.693*cos(a),2.826+1.693*sin(a),2.16,.345,.324,.335,.014,az=a-pi/2)
    for i in range(-5,6):box(alloy,i*.26,3.483,2.166,.082,1.49,.089)
    for x in [-10,-6,5.85,10.4]:
        box(red,x,3.241,2.05,1.522,3.785,.107)
        crest(x,3.642,2.112,1.482)
    for k in sides:
        box(stone,k*1.59,-2.011,17,.416,3.208,30,.024,ax=.136)
        for j in range(15):box(stone,k*1.59,1.779-.272*j,j*2+2,.475,.416,.961,.027)
    box(stone,0,-2.939,17,3.262,4.707,30,.017,ax=.136)
