import * as THREE from 'three';
import { CarMaterials } from './materials';

export interface InteriorRig {
  group: THREE.Group;
  steeringWheel: THREE.Group;
}

/**
 * Builds a sleek, low-profile dark coupe interior silhouette behind the dark tinted glass:
 * - Sculpted curved M Carbon bucket seats (NO boxy light-gray cubes!)
 * - Rounded low dashboard & center console tunnel
 * - Articulated M Sport steering wheel that turns smoothly with the front wheels
 */
function buildSculptedMSeat(materials: CarMaterials): THREE.Group {
  const seat = new THREE.Group();

  // Contoured lower cushion
  const baseGeo = new THREE.CapsuleGeometry(0.18, 0.22, 6, 14);
  baseGeo.rotateX(Math.PI / 2);
  baseGeo.scale(1.15, 0.42, 1.0);
  const base = new THREE.Mesh(baseGeo, materials.interiorDark);
  base.position.set(0, 0.34, 0.06);
  seat.add(base);

  // Curved sporty backrest + integrated headrest silhouette (stays safely below 1.18m roof!)
  const backGeo = new THREE.CapsuleGeometry(0.16, 0.42, 8, 16);
  backGeo.scale(1.15, 1.0, 0.44);
  const back = new THREE.Mesh(backGeo, materials.interiorDark);
  back.position.set(0, 0.69, -0.18);
  back.rotation.x = -0.24;
  seat.add(back);

  // Sculpted side bolsters hugging the backrest
  for (const s of [1, -1] as const) {
    const bolsterGeo = new THREE.CapsuleGeometry(0.052, 0.32, 6, 10);
    const bolster = new THREE.Mesh(bolsterGeo, materials.interiorTrim);
    bolster.position.set(s * 0.19, 0.64, -0.13);
    bolster.rotation.x = -0.24;
    bolster.rotation.z = s * 0.08;
    seat.add(bolster);
  }

  // Tapered integrated racing headrest
  const headGeo = new THREE.CapsuleGeometry(0.088, 0.10, 6, 12);
  headGeo.scale(1.05, 1.0, 0.58);
  const head = new THREE.Mesh(headGeo, materials.interiorDark);
  head.position.set(0, 1.01, -0.25);
  head.rotation.x = -0.14;
  seat.add(head);

  return seat;
}

export function buildBMWInterior(materials: CarMaterials): InteriorRig {
  const group = new THREE.Group();
  group.name = 'BMW_M4_Interior';

  // 1. Dark Cabin Floor Pan & Rear Parcel Shelf (keeps greenhouse solid & pitch-dark inside)
  const floorGeo = new THREE.BoxGeometry(1.32, 0.05, 1.85);
  const floor = new THREE.Mesh(floorGeo, materials.interiorDark);
  floor.position.set(0, 0.21, -0.25);
  group.add(floor);

  const rearDeck = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.06, 0.65), materials.interiorDark);
  rearDeck.position.set(0, 0.80, -1.28);
  group.add(rearDeck);

  // 2. Low Contoured Dark Dashboard & Center Console Tunnel
  const dashGeo = new THREE.CylinderGeometry(0.14, 0.18, 1.26, 16);
  dashGeo.rotateZ(Math.PI / 2);
  dashGeo.scale(1.0, 0.72, 1.15);
  const dash = new THREE.Mesh(dashGeo, materials.interiorDark);
  dash.position.set(0, 0.77, 0.50);
  group.add(dash);

  // Subtle curved BMW iDrive display silhouette (ultra-dark smoked glass, zero bright neon clutter)
  const screenGeo = new THREE.BoxGeometry(0.58, 0.105, 0.016);
  const screen = new THREE.Mesh(screenGeo, materials.glossBlackTrim);
  screen.position.set(0.14, 0.86, 0.44);
  screen.rotation.x = -0.18;
  group.add(screen);

  // Center console tunnel
  const consoleGeo = new THREE.BoxGeometry(0.24, 0.26, 1.15);
  const consoleMesh = new THREE.Mesh(consoleGeo, materials.interiorTrim);
  consoleMesh.position.set(0, 0.44, -0.05);
  group.add(consoleMesh);

  // 3. Sculpted Driver (+X LHD) & Passenger (-X) M Sport Seats
  const driverSeat = buildSculptedMSeat(materials);
  driverSeat.position.set(0.32, 0, -0.14);
  group.add(driverSeat);

  const passengerSeat = buildSculptedMSeat(materials);
  passengerSeat.position.set(-0.32, 0, -0.14);
  group.add(passengerSeat);

  // Low dark rear 2+2 seat bench
  const rearSeat = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.26, 0.42), materials.interiorDark);
  rearSeat.position.set(0, 0.56, -0.92);
  rearSeat.rotation.x = -0.22;
  group.add(rearSeat);

  // 4. Articulated M Sport Steering Wheel (LHD driver side x = +0.32)
  const steeringColumn = new THREE.Group();
  steeringColumn.position.set(0.32, 0.79, 0.26);
  steeringColumn.rotation.x = 0.34;
  group.add(steeringColumn);

  const steeringWheel = new THREE.Group();
  steeringWheel.name = 'SteeringWheel';
  steeringColumn.add(steeringWheel);

  const rimGeo = new THREE.TorusGeometry(0.155, 0.017, 12, 28);
  const rim = new THREE.Mesh(rimGeo, materials.interiorDark);
  steeringWheel.add(rim);

  // Subtle red 12-o'clock M racing marker band
  const markerGeo = new THREE.TorusGeometry(0.155, 0.0185, 8, 8, 0.16);
  const marker = new THREE.Mesh(markerGeo, materials.brakeCaliper);
  marker.rotation.z = Math.PI / 2 - 0.08;
  steeringWheel.add(marker);

  // Center airbag hub + 3 slim spokes
  const hubGeo = new THREE.CylinderGeometry(0.052, 0.056, 0.036, 18);
  hubGeo.rotateX(Math.PI / 2);
  steeringWheel.add(new THREE.Mesh(hubGeo, materials.interiorTrim));

  for (const ang of [0, Math.PI, -Math.PI / 2]) {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.024, 0.016), materials.interiorTrim);
    spoke.position.set(Math.cos(ang) * 0.075, Math.sin(ang) * 0.075, 0);
    spoke.rotation.z = ang;
    steeringWheel.add(spoke);
  }

  return { group, steeringWheel };
}
