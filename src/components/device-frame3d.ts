/**
 * The Device tab's 3D view: Expo's phone model (MIT, @expo/hub-client models,
 * fetched by the app on first use) with the live screen as its display. Drag
 * around the phone to turn it, double-click to put it back, and press on the
 * display to use the phone as usual.
 */
import type * as THREE_NS from "three";
import { api } from "../ipc";
import type { DeviceStream } from "./device-stream";

/** Which model each platform shows, and the node that is its display glass. */
const MODELS: Record<string, { file: string; display: string }> = {
  android: { file: "pixel-9-pro.glb", display: "Front • active OLED display" },
  ios: { file: "iphone-18-pro.glb", display: "Front • active display" }
};

export class Frame3D {
  private alive = true;
  private raf = 0;
  private landscape = false;
  /** The phone's width and height in model units, for framing it. */
  private span = { w: 1, h: 1 };
  private readonly restore: DeviceStream["pointAt"];
  private readonly cleanup: Array<() => void> = [];

  private constructor(
    private readonly THREE: typeof THREE_NS,
    private readonly renderer: THREE_NS.WebGLRenderer,
    private readonly scene: THREE_NS.Scene,
    private readonly camera: THREE_NS.PerspectiveCamera,
    private readonly controls: { update(): void; reset(): void; enabled: boolean; dispose(): void; saveState(): void },
    private readonly phone: THREE_NS.Object3D,
    private readonly display: THREE_NS.Mesh,
    private readonly texture: THREE_NS.CanvasTexture,
    private readonly stream: DeviceStream
  ) {
    this.restore = stream.pointAt;
  }

  static async create(host: HTMLElement, source: HTMLCanvasElement, platform: string, stream: DeviceStream): Promise<Frame3D> {
    const model = MODELS[platform];
    if (!model) throw new Error("There is no 3D model for this device.");
    const [THREE, { GLTFLoader }, { MeshoptDecoder }, { OrbitControls }, bytes] = await Promise.all([
      import("three"),
      import("three/examples/jsm/loaders/GLTFLoader.js"),
      import("three/examples/jsm/libs/meshopt_decoder.module.js"),
      import("three/examples/jsm/controls/OrbitControls.js"),
      api.deviceModel(model.file)
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.parseAsync(bytes, "");
    const phone = gltf.scene;
    let display: THREE_NS.Mesh | null = null;
    // The loader rewrites node names (spaces become "_"): match it the same way.
    const displayName = THREE.PropertyBinding.sanitizeNodeName(model.display);
    phone.traverse((node) => {
      if (!display && (node.name === displayName || node.name === model.display)) {
        // The glass may be a group around the mesh.
        node.traverse((child) => {
          if (!display && (child as THREE_NS.Mesh).isMesh) display = child as THREE_NS.Mesh;
        });
      }
    });
    if (!display) throw new Error("The model has no display.");
    const texture = new THREE.CanvasTexture(source);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = false;
    (display as THREE_NS.Mesh).material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = "dv-3d";
    renderer.domElement.tabIndex = 0;
    host.append(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2.2));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(0.4, 0.6, 1);
    scene.add(key);
    // Centre the phone on the origin, facing the camera (+Z).
    const box = new THREE.Box3().setFromObject(phone);
    const centre = box.getCenter(new THREE.Vector3());
    phone.position.sub(centre);
    const holder = new THREE.Group();
    holder.add(phone);
    scene.add(holder);
    const size = box.getSize(new THREE.Vector3());
    const camera = new THREE.PerspectiveCamera(30, 1, size.y / 100, size.y * 100);
    camera.position.set(0, 0, size.y * 3);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.enableDamping = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = new Frame3D(THREE, renderer, scene, camera, controls, holder, display, texture, stream);
    frame.span = { w: size.x, h: size.y };
    frame.wire(host);
    return frame;
  }

  /** A new frame was drawn on the source canvas. */
  /** Move the camera back until the whole phone fits the view, both ways. */
  private fit() {
    const { w, h } = this.landscape ? { w: this.span.h, h: this.span.w } : this.span;
    const half = Math.tan(this.THREE.MathUtils.degToRad(this.camera.fov / 2));
    const distance = Math.max(h / 2 / half, w / 2 / (half * this.camera.aspect)) * 1.12;
    this.camera.position.setLength(distance);
    const controls = this.controls as unknown as { minDistance: number; maxDistance: number };
    controls.minDistance = distance * 0.5;
    controls.maxDistance = distance * 2;
    this.controls.saveState();
  }

  update() {
    this.texture.needsUpdate = true;
    const canvas = this.texture.image as HTMLCanvasElement;
    const landscape = canvas.width > canvas.height;
    if (landscape !== this.landscape) {
      this.landscape = landscape;
      this.phone.rotation.z = landscape ? Math.PI / 2 : 0;
      this.fit();
    }
  }

  dispose() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    for (const off of this.cleanup.splice(0)) off();
    this.stream.pointAt = this.restore;
    this.controls.dispose();
    this.texture.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  /** Where a screen point lands on the display, as fractions of the picture. */
  private aim(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new this.THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new this.THREE.Raycaster();
    ray.setFromCamera(pointer, this.camera);
    const hit = ray.intersectObject(this.display, false)[0];
    if (!hit?.uv) return null;
    const x = Math.min(1, Math.max(0, hit.uv.x));
    const y = Math.min(1, Math.max(0, hit.uv.y));
    return { x, y };
  }

  private wire(host: HTMLElement) {
    const canvas = this.renderer.domElement;
    this.stream.pointAt = (x, y) => this.aim(x, y);
    // Its listeners go when the 3D view does.
    this.cleanup.push(this.stream.wireInputOn(canvas));
    // A press on the display is a touch; anywhere else turns the phone.
    const down = (event: PointerEvent) => {
      this.controls.enabled = this.aim(event.clientX, event.clientY) === null;
    };
    const reset = () => this.controls.reset();
    canvas.addEventListener("pointerdown", down, { capture: true });
    canvas.addEventListener("dblclick", reset);
    this.cleanup.push(() => {
      canvas.removeEventListener("pointerdown", down, { capture: true });
      canvas.removeEventListener("dblclick", reset);
    });
    const resize = new ResizeObserver(() => {
      const { width, height } = host.getBoundingClientRect();
      if (!width || !height) return;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.fit();
    });
    resize.observe(host);
    this.cleanup.push(() => resize.disconnect());
    const loop = () => {
      if (!this.alive) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }
}
