// Keep camera acquisition independent of modal visibility and the 3D compositor.
import {request} from './station'

self.onmessage=async(event:MessageEvent<ReadableStream<VideoFrame>>)=>{
  const reader=event.data.getReader()
  const canvas=new OffscreenCanvas(1,1)
  const context=canvas.getContext('2d',{willReadFrequently:true})
  if(!context){postMessage({error:'Недоступна обработка кадров камеры.'});return}
  try {
    while(true) {
      const result=await reader.read()
      if(result.done) break
      const frame=result.value
      try {
        const ratio=Math.min(1,960/Math.max(frame.displayWidth,frame.displayHeight))
        const width=Math.round(frame.displayWidth*ratio), height=Math.round(frame.displayHeight*ratio)
        if(width!==canvas.width||height!==canvas.height) {
          canvas.width=width
          canvas.height=height
          postMessage({width,height})
        }
        const start=performance.now()
        context.drawImage(frame,0,0,width,height)
        const jpeg=await canvas.convertToBlob({type:'image/jpeg',quality:.72})
        if(performance.now()-start<950) await request('/api/vision/frame','POST',jpeg)
      } catch(err){postMessage({error:err instanceof Error?err.message:String(err)})}
      finally {frame.close()}
      await new Promise(resolve=>setTimeout(resolve,100))
    }
  } finally {reader.releaseLock()}
}

