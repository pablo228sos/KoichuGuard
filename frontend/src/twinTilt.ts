import {Quaternion, Vector3} from 'three'
import type {Vec} from './station'

const MODEL_GRAVITY = new Vector3(0, -1, 0)
const STANDARD_GRAVITY = 9.80665

export function simulatedTwinAcceleration(roll: number, pitch: number): Vec {
  const rollRadians = roll*Math.PI/180
  const pitchRadians = pitch*Math.PI/180
  const horizontal = Math.cos(pitchRadians)*STANDARD_GRAVITY
  return [-Math.sin(pitchRadians)*STANDARD_GRAVITY, Math.sin(rollRadians)*horizontal, Math.cos(rollRadians)*horizontal]
}

// Correct the previous pose in world space. Near vertical, the accelerometer
// still defines a direction even when an individual Euler angle is ambiguous.
export function trackTwinTilt(pose: Quaternion, [x, y, z]: Vec) {
  const direction = new Vector3(y, -z, -x)
  const strength = direction.length()
  if (!Number.isFinite(strength) || strength < STANDARD_GRAVITY * .75 || strength > STANDARD_GRAVITY * 1.25) return
  direction.divideScalar(strength).applyQuaternion(pose)
  const correction = new Quaternion().setFromUnitVectors(direction, MODEL_GRAVITY)
  pose.premultiply(correction).normalize()
}

export function animateTwinTilt(pose: Quaternion, target: Quaternion, seconds: number): boolean {
  const remaining = pose.angleTo(target)
  if (remaining < .0004) return false
  const smoothFraction = -Math.expm1(-seconds / .11)
  const speedFraction = (Math.PI * 1.65 * seconds) / remaining
  pose.slerp(target, Math.min(smoothFraction, speedFraction))
  return true
}
