import{a as o,j as e}from"./vendor-react-2d9JCJuW.js";const u="trailytics",w=100,k=900,j=60,T=400;function S({size:m=1,message:l="Fetching analytics...",fullscreen:p=!1}){const[n,c]=o.useState(""),[s,a]=o.useState("typing"),i=o.useRef(null);o.useEffect(()=>{const r=()=>clearTimeout(i.current);return s==="typing"&&(n.length<u.length?i.current=setTimeout(()=>{c(u.slice(0,n.length+1))},w):i.current=setTimeout(()=>a("holding"),k)),s==="holding"&&(i.current=setTimeout(()=>a("deleting"),0)),s==="deleting"&&(n.length>0?i.current=setTimeout(()=>{c(n.slice(0,-1))},j):i.current=setTimeout(()=>a("pausing"),T)),s==="pausing"&&(i.current=setTimeout(()=>a("typing"),0)),r},[n,s]);const t=m,f=[10*t,16*t,22*t],g=7*t,y=3*t,h=12*t,b=18*t,x={display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:20*t,...p?{position:"fixed",inset:0,backgroundColor:"rgba(255,255,255,0.94)",backdropFilter:"blur(6px)",WebkitBackdropFilter:"blur(6px)",zIndex:9999}:{}};return e.jsxs("div",{style:x,children:[e.jsx("style",{children:`
        @keyframes tl-tw-barBounce {
          0%, 100% { transform: scaleY(1); }
          50%       { transform: scaleY(0.4); }
        }
        @keyframes tl-tw-caret {
          0%, 100% { opacity: 1; }
          50%       { opacity: 0; }
        }
        @keyframes tl-tw-subFade {
          0%, 100% { opacity: 0.5; }
          50%       { opacity: 1; }
        }
        .tl-tw-b1 {
          animation: tl-tw-barBounce 0.8s ease-in-out infinite;
          animation-delay: 0s;
          transform-origin: bottom;
        }
        .tl-tw-b2 {
          animation: tl-tw-barBounce 0.8s ease-in-out infinite;
          animation-delay: 0.12s;
          transform-origin: bottom;
        }
        .tl-tw-b3 {
          animation: tl-tw-barBounce 0.8s ease-in-out infinite;
          animation-delay: 0.24s;
          transform-origin: bottom;
        }
        .tl-tw-caret {
          animation: tl-tw-caret 0.7s step-end infinite;
        }
        .tl-tw-sub {
          animation: tl-tw-subFade 2s ease-in-out infinite;
        }
      `}),e.jsxs("div",{style:{display:"flex",alignItems:"center",gap:8*t},children:[e.jsx("div",{style:{display:"flex",alignItems:"flex-end",gap:y},children:f.map((r,d)=>e.jsx("div",{className:`tl-tw-b${d+1}`,style:{width:g,height:r,background:"#E8364F",borderRadius:2*t}},d))}),e.jsxs("svg",{width:h,height:b,viewBox:"0 0 12 18",fill:"none",xmlns:"http://www.w3.org/2000/svg","aria-hidden":"true",children:[e.jsx("line",{x1:"6",y1:"17",x2:"6",y2:"2",stroke:"#111",strokeWidth:"2.5",strokeLinecap:"round"}),e.jsx("polyline",{points:"1,7 6,1 11,7",fill:"none",stroke:"#111",strokeWidth:"2.5",strokeLinejoin:"round",strokeLinecap:"round"})]}),e.jsxs("div",{style:{display:"flex",alignItems:"baseline"},children:[e.jsx("span",{style:{fontSize:28*t,fontWeight:700,fontFamily:"'Georgia', 'Times New Roman', serif",color:"#111",letterSpacing:-.5*t,lineHeight:1,minWidth:0},children:n}),e.jsx("span",{className:"tl-tw-caret",style:{display:"inline-block",width:2.5*t,height:28*t,background:"#E8364F",borderRadius:1,marginLeft:2*t,verticalAlign:"bottom"}})]})]}),l&&e.jsx("p",{className:"tl-tw-sub",style:{margin:0,fontSize:12*t,color:"#999",letterSpacing:"0.1em",textTransform:"uppercase",fontFamily:"system-ui, -apple-system, sans-serif",fontWeight:500},children:l})]})}export{S as T};
