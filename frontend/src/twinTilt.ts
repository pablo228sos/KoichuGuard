import {Euler, Quaternion, Vector3} from 'three'
import type {Vec} from './station'

const MODEL_UP = new Vector3(0, 1, 0)
const STANDARD_GRAVITY = 9.80665

// The PCB is mounted a quarter turn within the enclosure's front plane.
export function collarAxes([x,y,z]:Vec): Vec {
  return [y,-x,z]
}

export function simulatedTwinAcceleration(roll: number, pitch: number): Vec {
  const rollRadians = roll*Math.PI/180
  const pitchRadians = pitch*Math.PI/180
  const vertical = Math.cos(rollRadians)*STANDARD_GRAVITY
  return [-Math.sin(rollRadians)*STANDARD_GRAVITY, Math.cos(pitchRadians)*vertical, -Math.sin(pitchRadians)*vertical]
}

export function twinAngles(pose: Quaternion) {
  const rotation = new Euler().setFromQuaternion(pose,'ZYX')
  return {x:-rotation.z*180/Math.PI,y:rotation.x*180/Math.PI}
}

// Correct the previous pose in world space. Near vertical, the accelerometer
// still defines a direction even when an individual Euler angle is ambiguous.
export function trackTwinTilt(pose: Quaternion, [x, y, z]: Vec, weight = 1) {
  const direction = new Vector3(x,y,z)
  const strength = direction.length()
  if (!Number.isFinite(strength) || strength < STANDARD_GRAVITY * .75 || strength > STANDARD_GRAVITY * 1.25) return
  direction.divideScalar(strength).applyQuaternion(pose)
  const correction = new Quaternion().setFromUnitVectors(direction, MODEL_UP)
  if (weight < 1) correction.slerp(new Quaternion(), 1-weight)
  pose.premultiply(correction).normalize()
}

export function advanceTwinPose(pose: Quaternion, acceleration: Vec, gyro: Vec, seconds: number) {
  if (seconds <= 0 || seconds > .65) return
  const axis = new Vector3(...collarAxes(gyro))
  const speed = axis.length()
  if (speed >= 1.5) {
    axis.divideScalar(speed)
    pose.multiply(new Quaternion().setFromAxisAngle(axis,speed*seconds*Math.PI/180))
  }
  // A weak gravity correction anchors tilt while the measured gyro sets the
  // short-term rotation axis, even when the board is being moved sideways.
  trackTwinTilt(pose,collarAxes(acceleration),-Math.expm1(-seconds/1.1))
}

export function animateTwinTilt(pose: Quaternion, target: Quaternion, seconds: number): boolean {
  const remaining = pose.angleTo(target)
  if (remaining < .0004) return false
  const smoothFraction = -Math.expm1(-seconds / .11)
  const speedFraction = (Math.PI * 1.65 * seconds) / remaining
  pose.slerp(target, Math.min(smoothFraction, speedFraction))
  return true
}
