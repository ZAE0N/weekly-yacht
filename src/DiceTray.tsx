import { useEffect, useRef, type ReactNode } from "react";
import {
  CircleGeometry, DirectionalLight, Group, HemisphereLight, MathUtils, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, OrthographicCamera, PCFSoftShadowMap, PlaneGeometry, Quaternion, Scene,
  RingGeometry, ShadowMaterial, Vector3, Vector4, WebGLRenderer,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export type DiceRoll = { kept: number; first: boolean };
export type DiceTransfer = { index: number; slot: number; toRack: boolean };

const up = new Vector3(0, 1, 0);
const forward = new Vector3(0, 0, 1);
const sides = [
  new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(1, 0, 0),
  new Vector3(-1, 0, 0), new Vector3(0, 0, -1), new Vector3(0, -1, 0),
];
const pips = [[4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const dieSize = 0.7;
const targetHeight = dieSize / 2;
const cornerRadius = 0.098;
const tableWidth = 10;
const rollDuration = 1050;
const throwSpacing = 43;

function landed(face: number, yaw: number) {
  const upright = new Quaternion().setFromUnitVectors(sides[face - 1], up);
  return upright.premultiply(new Quaternion().setFromAxisAngle(up, yaw));
}

function landingPositions(previous: Vector3[], held: number, depth: number) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const chosen = previous.filter((_, index) => Boolean(held & (1 << index)));
    const result: Vector3[] = [];
    for (let index = 0; index < previous.length; index++) {
      if (held & (1 << index)) {
        result.push(previous[index]);
        continue;
      }
      for (let sample = 0; sample < 60; sample++) {
        const x = MathUtils.randFloat(-4.0, 4.0);
        const z = MathUtils.randFloat(-depth, depth);
        if (chosen.some((point) => (point.x - x) ** 2 + (point.z - z) ** 2 < 1.28 ** 2)) continue;
        const position = new Vector3(x, targetHeight, z);
        result.push(position);
        chosen.push(position);
        break;
      }
      if (result.length !== index + 1) break;
    }
    if (result.length === previous.length) return result;
  }
  return previous;
}

function bounce(progress: number) {
  if (progress < 0.36) return 1.15 * Math.sin(Math.PI * progress / 0.36);
  if (progress < 0.62) return 0.55 * Math.sin(Math.PI * (progress - 0.36) / 0.26);
  if (progress < 0.83) return 0.22 * Math.sin(Math.PI * (progress - 0.62) / 0.21);
  return 0.07 * Math.sin(Math.PI * (progress - 0.83) / 0.17);
}

function createTray(host: HTMLElement, hitAreas: HTMLElement, layer: HTMLElement, rack: HTMLElement) {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.autoClear = false;
  renderer.domElement.setAttribute("aria-hidden", "true");
  layer.append(renderer.domElement);

  const scene = new Scene();
  const camera = new OrthographicCamera(-5, 5, 2, -2, 0.1, 30);
  camera.position.set(0, 10, 2.85);
  camera.lookAt(0, 0.38, 0);
  const ambient = new HemisphereLight(0xfff5eb, 0x6c4884, 2.5);
  scene.add(ambient);

  const light = new DirectionalLight(0xffefe3, 2.8);
  light.position.set(-3, 7, 4);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.camera.left = -6;
  light.shadow.camera.right = 6;
  light.shadow.camera.top = 6;
  light.shadow.camera.bottom = -6;
  light.shadow.normalBias = 0.018;
  light.shadow.radius = 3;
  scene.add(light);

  const floorGeometry = new PlaneGeometry(16, 15);
  const floorMaterial = new ShadowMaterial({ opacity: 0.35 });
  const floor = new Mesh(floorGeometry, floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const dieGeometry = new RoundedBoxGeometry(dieSize, dieSize, dieSize, 4, cornerRadius);
  const dieMaterial = new MeshPhysicalMaterial({ color: 0xf3e6d6, roughness: 0.36, clearcoat: 0.22 });
  const pipGeometry = new CircleGeometry(0.056, 24);
  const pipMaterial = new MeshStandardMaterial({ color: 0x591834, roughness: 0.61 });
  const impactGeometry = new RingGeometry(0.39, 0.43, 28);

  const dice = Array.from({ length: 5 }, (_, index) => {
    const object = new Group();
    const mesh = new Mesh(dieGeometry, dieMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    object.add(mesh);

    sides.forEach((normal, side) => {
      const face = new Group();
      face.position.copy(normal).multiplyScalar(targetHeight + 0.001);
      face.quaternion.setFromUnitVectors(forward, normal);
      pips[side].forEach((spot) => {
        const pip = new Mesh(pipGeometry, pipMaterial);
        pip.position.set((spot % 3 - 1) * 0.155, (1 - Math.floor(spot / 3)) * 0.155, 0);
        face.add(pip);
      });
      object.add(face);
    });

    object.position.set((index - 2) * tableWidth / 5, targetHeight, 0);
    object.visible = false;
    const impact = new Mesh(impactGeometry, new MeshBasicMaterial({
      color: 0xeed1aa, transparent: true, depthWrite: false,
    }));
    impact.rotation.x = -Math.PI / 2;
    impact.visible = false;
    scene.add(object, impact);
    return { object, impact, yaw: 0 };
  });

  const flight = new Scene();
  const flightLight = new DirectionalLight(0xffeedd, 2.2);
  flightLight.position.set(-2, 4, 8);
  flight.add(ambient.clone(), flightLight);
  const flightCamera = new OrthographicCamera(0, 1, 0, -1, 0.1, 40);
  flightCamera.position.z = 25;
  const flightDie = dice[0].object.clone();
  flightDie.visible = false;
  flight.add(flightDie);

  let frame = 0;
  let firstPaint = true;
  let moving = false;
  let depth = 1.03;
  const field = new Vector4();
  const board = new Vector4();
  const render = () => {
    renderer.setScissorTest(false);
    renderer.clear();
    renderer.setViewport(board);
    renderer.setScissor(board);
    renderer.setScissorTest(true);
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    if (flightDie.visible) {
      renderer.setViewport(field);
      renderer.clearDepth();
      renderer.render(flight, flightCamera);
    }
  };
  const stop = () => window.cancelAnimationFrame(frame);
  const screen = new Vector3();
  const moveHitAreas = () => {
    dice.forEach(({ object }, index) => {
      screen.copy(object.position).project(camera);
      const target = hitAreas.children[index] as HTMLElement | undefined;
      target?.style.setProperty("--die-x", `${(screen.x + 1) * 50}%`);
      target?.style.setProperty("--die-y", `${(1 - screen.y) * 50}%`);
    });
  };
  const resize = () => {
    const { clientWidth, clientHeight } = host;
    const { clientWidth: width, clientHeight: height } = layer;
    if (!clientWidth || !clientHeight || !width || !height) return;
    const fieldRect = layer.getBoundingClientRect();
    const boardRect = host.getBoundingClientRect();
    field.set(0, 0, width, height);
    board.set(boardRect.left - fieldRect.left, fieldRect.bottom - boardRect.bottom, clientWidth, clientHeight);
    const halfHeight = tableWidth / 2 * (clientHeight / clientWidth);
    const fittedDepth = MathUtils.clamp(halfHeight - 0.8, 0.7, 3.9);
    if (!moving && fittedDepth !== depth) {
      for (const { object } of dice) object.position.z *= fittedDepth / depth;
    }
    depth = fittedDepth;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    flightCamera.right = width;
    flightCamera.bottom = -height;
    flightCamera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    render();
    if (!moving) moveHitAreas();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();

  function present(faces: number[], held: number, roll: DiceRoll | null, transfer: DiceTransfer | null, done: () => void) {
    stop();
    flightDie.visible = false;
    const previousPositions = dice.map(({ object }) => object.position.clone());
    const previousRotations = dice.map(({ object }) => object.quaternion.clone());
    const destinations = roll || firstPaint ? landingPositions(previousPositions, roll?.kept ?? 0, depth) : previousPositions;
    const rolling = dice.map((_, index) => Boolean(roll && !(roll.kept & (1 << index))));
    dice.forEach((die, index) => {
      if (rolling[index] || firstPaint) die.yaw = MathUtils.randFloat(-0.43, 0.43);
    });
    const targets = faces.map((face, index) => landed(face, dice[index].yaw));
    firstPaint = false;

    const settle = () => {
      moving = false;
      flightDie.visible = false;
      dice.forEach(({ object, impact }, index) => {
        impact.visible = false;
        object.visible = !(held & (1 << index));
        object.position.copy(destinations[index]);
        object.position.z = MathUtils.clamp(object.position.z, -depth, depth);
        object.quaternion.copy(targets[index]);
      });
      render();
      moveHitAreas();
      if (roll || transfer) done();
    };

    if (transfer && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const { index, toRack } = transfer;
      const slot = rack.children[transfer.slot]?.getBoundingClientRect();
      if (slot) {
        const bounds = layer.getBoundingClientRect();
        const center = destinations[index].clone().project(camera);
        const tablePoint = new Vector3(board.x + (center.x + 1) * board.z / 2, board.y + (center.y + 1) * board.w / 2 - field.w, 0);
        const rackPoint = new Vector3(slot.left + slot.width / 2 - bounds.left, bounds.top - slot.top - slot.height / 2, 0);
        const tablePose = camera.quaternion.clone().invert().multiply(targets[index]);
        const rackPose = new Quaternion().setFromUnitVectors(sides[faces[index] - 1], forward);
        const from = toRack ? tablePoint : rackPoint;
        const to = toRack ? rackPoint : tablePoint;
        const fromPose = toRack ? tablePose : rackPose;
        const toPose = toRack ? rackPose : tablePose;
        const boardSize = board.z / tableWidth;
        const rackSize = Math.min(slot.width, slot.height) * 0.76 / dieSize;
        const tiltAxis = new Vector3(0.75, toRack ? 0.3 : -0.3, 0.1).normalize();
        const tilt = new Quaternion();
        const startedAt = performance.now();

        moving = true;
        dice[index].object.visible = false;
        flightDie.visible = true;
        const animateTransfer = (now: number) => {
          const progress = MathUtils.clamp((now - startedAt) / 330, 0, 1);
          const ease = MathUtils.smoothstep(progress, 0, 1);
          const lift = Math.sin(Math.PI * ease);
          flightDie.position.lerpVectors(from, to, ease);
          flightDie.position.y += lift * Math.min(27, boardSize * 0.5);
          flightDie.scale.setScalar(MathUtils.lerp(toRack ? boardSize : rackSize, toRack ? rackSize : boardSize, ease) * (1 + lift * 0.14));
          flightDie.quaternion.slerpQuaternions(fromPose, toPose, ease);
          flightDie.quaternion.premultiply(tilt.setFromAxisAngle(tiltAxis, lift * 1.25));
          render();
          if (progress < 1) frame = window.requestAnimationFrame(animateTransfer);
          else settle();
        };
        animateTransfer(startedAt);
        return;
      }
    }

    if (!rolling.some(Boolean) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      settle();
      return;
    }

    moving = true;
    const beganAt = performance.now();
    const spin = new Quaternion();
    const tilted = new Quaternion();
    const rotation = new Matrix4();
    const ricochet = MathUtils.randInt(0, dice.length - 1);
    const launches = dice.map((_, index) => ({
      origin: roll?.first
        ? new Vector3(MathUtils.randFloat(-4.1, 4.1), targetHeight, -depth - 1.9)
        : previousPositions[index],
      axis: new Vector3(0.88, MathUtils.randFloat(-0.58, 0.58), MathUtils.randFloat(-0.8, 0.8)).normalize(),
      spin: MathUtils.randFloat(7.0, 10.6),
      swerve: MathUtils.randFloat(-1.05, 1.05),
      bank: index === ricochet
        ? new Vector3(MathUtils.randFloat(4.1, 4.4) * (destinations[index].x < 0 ? -1 : 1), 0, destinations[index].z * 0.34)
        : null,
    }));

    function animate(now: number) {
      const elapsed = now - beganAt;
      dice.forEach((die, index) => {
        if (!rolling[index]) return;
        const launch = launches[index];
        const progress = MathUtils.clamp((elapsed - index * throwSpacing) / rollDuration, 0, 1);
        if (progress === 0) return;
        die.object.visible = true;
        const decay = 1 - progress;
        const travel = 1 - decay ** 2.65;
        const drift = Math.sin(Math.PI * progress * 2) * decay * launch.swerve;
        spin.setFromAxisAngle(launch.axis, travel * Math.PI * launch.spin);
        tilted.multiplyQuaternions(spin, previousRotations[index]);
        die.object.quaternion.slerpQuaternions(tilted, targets[index], MathUtils.smoothstep(progress, 0.67, 1));
        const m = rotation.makeRotationFromQuaternion(die.object.quaternion).elements;
        const verticalSpan = Math.abs(m[1]) + Math.abs(m[5]) + Math.abs(m[9]);
        const contactHeight = (targetHeight - cornerRadius) * verticalSpan + cornerRadius;
        const destination = destinations[index];
        const from = launch.bank && travel > 0.53 ? launch.bank : launch.origin;
        const to = launch.bank && travel <= 0.53 ? launch.bank : destination;
        const segment = launch.bank ? travel <= 0.53 ? travel / 0.53 : (travel - 0.53) / 0.47 : travel;
        die.object.position.set(
          MathUtils.clamp(MathUtils.lerp(from.x, to.x, segment) + drift, -4.48, 4.48),
          contactHeight + bounce(progress),
          MathUtils.lerp(from.z, to.z, segment),
        );
        const ripple = (progress - 0.83) / 0.16;
        die.impact.visible = ripple > 0 && ripple < 1;
        if (die.impact.visible) {
          die.impact.position.set(die.object.position.x, 0.003, die.object.position.z);
          die.impact.scale.setScalar(0.95 + ripple * 0.85);
          die.impact.material.opacity = 0.16 * (1 - ripple);
        }
      });
      render();
      if (elapsed < rollDuration + (dice.length - 1) * throwSpacing) frame = window.requestAnimationFrame(animate);
      else settle();
    }

    frame = window.requestAnimationFrame(animate);
  }

  function dispose() {
    stop();
    observer.disconnect();
    for (const resource of [floorGeometry, floorMaterial, dieGeometry, dieMaterial, pipGeometry, pipMaterial, impactGeometry]) {
      resource.dispose();
    }
    for (const { impact } of dice) impact.material.dispose();
    light.shadow.dispose();
    renderer.dispose();
    renderer.domElement.remove();
    renderer.forceContextLoss();
  }

  return { canvas: renderer.domElement, present, stop, dispose };
}

export default function DiceTray({ faces, held, roll, transfer, onSettled, children, canvasLayer, rackSlots }: {
  faces: number[];
  held: number;
  roll: DiceRoll | null;
  transfer: DiceTransfer | null;
  onSettled: () => void;
  children: ReactNode;
  canvasLayer: { current: HTMLDivElement | null };
  rackSlots: { current: HTMLDivElement | null };
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const hitAreas = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createTray>>(null);

  useEffect(() => {
    const host = stage.current!;
    const container = wrapper.current!;
    if (!("WebGL2RenderingContext" in window)) return;
    let tray: ReturnType<typeof createTray>;
    try {
      tray = createTray(host, hitAreas.current!, canvasLayer.current!, rackSlots.current!);
    } catch {
      return;
    }
    scene.current = tray;
    container.dataset.renderer = "webgl";
    const contextLost = () => {
      tray.stop();
      scene.current = null;
      container.dataset.renderer = "2d";
      onSettled();
    };
    tray.canvas.addEventListener("webglcontextlost", contextLost);
    return () => {
      tray.canvas.removeEventListener("webglcontextlost", contextLost);
      tray.dispose();
      scene.current = null;
    };
  }, [canvasLayer, rackSlots, onSettled]);

  useEffect(() => {
    const tray = scene.current;
    if (tray) tray.present(faces, held, roll, transfer, onSettled);
    else if (roll || transfer) onSettled();
    return () => tray?.stop();
  }, [faces, held, roll, transfer, onSettled]);

  return (
    <div ref={wrapper} className="dice-tray" data-renderer="2d" data-rolling={Boolean(roll)}
      data-transfer={transfer ? transfer.toRack ? "to-rack" : "to-board" : undefined}>
      <div className="dice-tray-stage" ref={stage} />
      <div className="dice-row dice-tray-controls" ref={hitAreas} role="group" aria-label="주사위 5개">{children}</div>
    </div>
  );
}
