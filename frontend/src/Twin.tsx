import {useEffect, useRef, useState} from 'react'
import * as THREE from 'three'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import {number, type Point, type Vec} from './station'
import {advanceTwinPose, animateTwinTilt, collarAxes, trackTwinTilt, twinAngles} from './twinTilt'

type PoseSample = {acceleration: Vec; gyro?: Vec; uptime: number; boot: string}

export function Twin({acceleration, gyro, uptime, boot, fresh, simulated, expanded = false, paused=false}: {
  acceleration?: Vec; gyro?: Vec; uptime?:number; boot?:string
  fresh: boolean; simulated: boolean; expanded?: boolean; paused?:boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef<PoseSample | null>(null)
  const zeroRequested = useRef(false)
  const repaint = useRef(true)
  const paint = useRef<((pose: THREE.Quaternion) => void) | null>(null)
  const suspended = useRef(paused)
  suspended.current=paused
  const [readout, setReadout] = useState<Point>({x: 0, y: 0})
  const [fallback, setFallback] = useState(false)
  current.current = fresh&&acceleration&&uptime!=null&&boot
    ? {acceleration,gyro:simulated?undefined:gyro,uptime,boot}
    : null

  useEffect(() => {
    const sensorPose = new THREE.Quaternion()
    const zeroPose = new THREE.Quaternion()
    const shown = new THREE.Quaternion()
    const destination = new THREE.Quaternion()
    const cssMatrix = new THREE.Matrix4()
    const flipY = new THREE.Matrix4().makeScale(1,-1,1)
    let lastSample: PoseSample | null = null
    let lastFrame = 0
    let raf = 0
    function render(time: number) {
      raf = requestAnimationFrame(render)
      const seconds = lastFrame ? Math.min((time-lastFrame)/1000, .04) : 1/60
      lastFrame = time
      if (document.hidden || suspended.current) return

      const sample = current.current
      let updated = false
      if (sample && (sample.boot!==lastSample?.boot || sample.uptime!==lastSample.uptime)) {
        if (!lastSample || lastSample.boot!==sample.boot) {
          trackTwinTilt(sensorPose,sample.gyro?collarAxes(sample.acceleration):sample.acceleration)
        } else if (sample.gyro) {
          const seconds=((sample.uptime-lastSample.uptime)>>>0)/1000
          advanceTwinPose(sensorPose,sample.acceleration,sample.gyro,seconds)
        } else {
          trackTwinTilt(sensorPose,sample.acceleration)
        }
        lastSample = sample
        updated = true
      }
      if (sample && zeroRequested.current) {
        zeroRequested.current = false
        zeroPose.copy(sensorPose).invert()
        updated = true
      }
      destination.multiplyQuaternions(zeroPose, sensorPose)
      if (updated) setReadout(twinAngles(destination))
      const animated = animateTwinTilt(shown, destination, seconds)
      if (!animated && !repaint.current) return
      repaint.current = false
      if (paint.current) {
        paint.current(shown)
      } else {
        cssMatrix.makeRotationFromQuaternion(shown).premultiply(flipY).multiply(flipY)
        const values = cssMatrix.elements.map(value=>Math.abs(value)<1e-8 ? 0 : value)
        host.current?.style.setProperty('--twin-fallback-transform', `matrix3d(${values.join(',')})`)
      }
    }
    raf = requestAnimationFrame(render)
    return () => cancelAnimationFrame(raf)
  },[])

  useEffect(() => {
    const element = host.current
    if (!element) return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({alpha: true, antialias: true})
    } catch {
      setFallback(true)
      return
    }
    const contextLost = (event: Event) => {
      event.preventDefault()
      paint.current = null
      repaint.current = true
      setFallback(true)
    }
    const contextRestored = () => { paint.current = draw; repaint.current = true; setFallback(false) }
    renderer.domElement.addEventListener('webglcontextlost', contextLost)
    renderer.domElement.addEventListener('webglcontextrestored', contextRestored)
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7))
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    element.append(renderer.domElement)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 50)
    camera.position.set(0, 0, 5.3)
    camera.lookAt(0, 0, 0)
    scene.add(new THREE.HemisphereLight('#e6f5ff', '#26323b', 2.2))
    const key = new THREE.DirectionalLight('#e2f1ff', 3.2)
    key.position.set(-2.6, 3, 4)
    scene.add(key)
    const rim = new THREE.DirectionalLight('#52d5aa', 2.3)
    rim.position.set(4, 1, -1)
    scene.add(rim)
    const tag = new THREE.Group()
    scene.add(tag)
    const box = (w: number, h: number, depth: number, radius: number, color: number, x: number, y: number, z: number, metalness = .15) => {
      const mesh = new THREE.Mesh(new RoundedBoxGeometry(w,h,depth,3,radius),
        new THREE.MeshStandardMaterial({color, roughness: .43, metalness}))
      mesh.position.set(x,y,z)
      tag.add(mesh)
    }
    box(2.26,1.34,.66,.16,0x222c2f,0,0,0)
    box(2.21,1.30,.07,.13,0x80918c,0,0,.27,.4)
    box(2.19,1.28,.13,.12,0x495554,0,0,.34,.3)
    box(2.06,1.14,.06,.1,0x333e40,0,0,.40)
    box(1.12,.53,.04,.045,0x081316,-.19,.02,.43)
    box(.42,.42,.035,.04,0x171f23,.67,.07,.441)
    box(.34,.34,.058,.035,0xceb991,.67,.07,.46)
    box(.065,.065,.010,.015,0xb5a371,.67,.07,.494,.48)
    box(.26,.08,.08,.025,0x0b0e10,0,-.66,.08)
    for (const sign of [-1,1]) {
      box(.24,.76,.4,.075,0x151b20,sign*1.12,0,0)
      box(.39,.09,.12,.035,0x515d57,sign*1.39,.25,-.04)
      box(.39,.09,.12,.035,0x515d57,sign*1.39,-.25,-.04)
      box(.09,.55,.12,.035,0x515d57,sign*1.58,0,-.04)
      for (const y of [-.43,.43]) {
        const head = new THREE.Mesh(new THREE.CylinderGeometry(.045,.045,.02,14),new THREE.MeshStandardMaterial({color:0x99a4a2,metalness:.55,roughness:.36}))
        head.rotation.x=Math.PI/2
        head.position.set(sign*.87,y,.442)
        tag.add(head)
        box(.051,.009,.006,.002,0x33393a,sign*.87,y,.454)
      }
    }
    const screen = document.createElement('canvas')
    screen.width = 320
    screen.height = 132
    const ctx = screen.getContext('2d')!
    ctx.fillStyle = '#0d191c'
    ctx.fillRect(0,0,320,132)
    ctx.fillStyle = '#9af1ca'
    ctx.font = 'bold 35px monospace'
    ctx.fillText('TAG / 01',20,52)
    ctx.font = '22px monospace'
    ctx.fillText('KOICHUGUARD',20,101)
    const texture = new THREE.CanvasTexture(screen)
    texture.colorSpace = THREE.SRGBColorSpace
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.04,.45), new THREE.MeshBasicMaterial({map:texture}))
    face.position.set(-.19,.02,.46)
    tag.add(face)
    const resize = () => {
      const width = Math.max(1, element.clientWidth)
      const height = Math.max(1, element.clientHeight)
      renderer.setSize(width, height)
      camera.aspect = width / height
      camera.position.z = Math.max(3.95, 5.75 / camera.aspect)
      camera.lookAt(0,0,0)
      camera.updateProjectionMatrix()
      renderer.render(scene, camera)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    function draw(pose: THREE.Quaternion) {
      tag.quaternion.copy(pose)
      renderer.render(scene, camera)
    }
    paint.current = draw
    repaint.current = true
    return () => {
      paint.current = null
      observer.disconnect()
      renderer.domElement.removeEventListener('webglcontextlost', contextLost)
      renderer.domElement.removeEventListener('webglcontextrestored', contextRestored)
      scene.traverse(node => {
        if (node instanceof THREE.Mesh) { node.geometry.dispose(); node.material.dispose() }
      })
      texture.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [])

  return <div className={`twin ${expanded ? 'expanded' : ''}`}>
    <div className={`model-stage ${fallback ? 'fallback' : ''}`} ref={host} data-roll={fresh?readout.x:undefined} data-pitch={fresh?readout.y:undefined}>
      <div className="model-reticle" />
      {fallback && <div className="model-2d" style={{transform:'perspective(400px) var(--twin-fallback-transform, scale(1))'}}>
        <span>TAG / 01</span>
      </div>}
      <span className="model-label">{fallback ? '2D · ' : ''}{fresh ? simulated ? 'ИМИТАЦИЯ IMU' : 'IMU АКТИВЕН' : 'НАКЛОН НЕДОСТУПЕН'}</span>
    </div>
    <div className="twin-controls">
      <div>Крен <b>{fresh ? number(readout.x) + '°' : '—'}</b></div>
      <div>Тангаж <b>{fresh ? number(readout.y) + '°' : '—'}</b></div>
      <button disabled={!fresh} onClick={() => {zeroRequested.current=true}}>Обнулить</button>
    </div>
  </div>
}
