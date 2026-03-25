"use strict";

// Erzeugt den WebGL-Renderer und haengt dessen Canvas in die Seite ein.
function initRenderer(container) {
	renderer = new THREE.WebGLRenderer({ antialias: true });
	renderer.setPixelRatio(window.devicePixelRatio);
	renderer.setClearColor(0xffffff, 1.0);
	renderer.setSize(window.innerWidth, window.innerHeight);
	container.appendChild(renderer.domElement);
}

// Legt die Perspektivkamera an und setzt sie zunaechst etwas vor das Objekt.
function initCamera() {
	camera = new THREE.PerspectiveCamera(45.0, window.innerWidth / window.innerHeight, 0.1, 1000);
	camera.position.z = 3.5;
}

// Die Szene ist der Sammelcontainer fuer alle sichtbaren Objekte.
function initScene() {
	scene = new THREE.Scene();
	scene.background = new THREE.Color(0xffffff);
}

// Das Licht haengt an der Kamera, damit die Beleuchtung beim Navigieren stabil bleibt.
function initLights() {
	let ambient = new THREE.AmbientLight(0xffffff, 0.35);
	camera.add(ambient);

	let point = new THREE.PointLight(0xffffff);
	point.position.set(2, 20, 15);
	camera.add(point);

	scene.add(camera);
}

// TrackballControls uebernehmen die Kamerasteuerung; Raycaster und Pointer werden spaeter fuer Klicks gebraucht.
function initControls() {
	controls = new THREE.TrackballControls(camera, renderer.domElement);
	controls.rotateSpeed = 5.0;
	raycaster = new THREE.Raycaster();
	pointer = new THREE.Vector2();
}

// Baut aus den mathematischen Mesh-Daten die BufferGeometry fuer Three.js.
function initThreeMesh() {
	threeGeometry = new THREE.BufferGeometry();

	let vertexCount = surfaceMesh.vertices.length;
	positions = new Float32Array(vertexCount * 3);
	normals = new Float32Array(vertexCount * 3);
	colors = new Float32Array(vertexCount * 3);

	for (let v of surfaceMesh.vertices) {
		let i = v.index;
		let position = surfaceGeometry.positions[v];
		let normal = surfaceGeometry.vertexNormalEquallyWeighted(v);

		// Jede Vertex-Position wird als x/y/z-Triple in den Positionspuffer geschrieben.
		positions[3 * i + 0] = position.x;
		positions[3 * i + 1] = position.y;
		positions[3 * i + 2] = position.z;

		// Normalen werden fuer die Lichtberechnung des Materials benoetigt.
		normals[3 * i + 0] = normal.x;
		normals[3 * i + 1] = normal.y;
		normals[3 * i + 2] = normal.z;

		// Zu Beginn erhalten alle Vertices dieselbe Grundfarbe; spaeter ersetzt die Heatmap diese Werte.
		colors[3 * i + 0] = DEFAULT_COLOR.x;
		colors[3 * i + 1] = DEFAULT_COLOR.y;
		colors[3 * i + 2] = DEFAULT_COLOR.z;
	}

	indices = new Uint32Array(surfaceMesh.faces.length * 3);
	for (let f of surfaceMesh.faces) {
		let i = 0;
		// Jede Dreiecksflaeche speichert nur die drei Vertex-Indizes, nicht die Positionen selbst.
		for (let v of f.adjacentVertices()) {
			indices[3 * f.index + i++] = v.index;
		}
	}

	threeGeometry.setIndex(new THREE.BufferAttribute(indices, 1));
	threeGeometry.addAttribute("position", new THREE.BufferAttribute(positions, 3));
	threeGeometry.addAttribute("normal", new THREE.BufferAttribute(normals, 3));
	threeGeometry.addAttribute("color", new THREE.BufferAttribute(colors, 3));

	let material = new THREE.MeshPhongMaterial({
		vertexColors: THREE.VertexColors,
		// Polygon offset reduziert Flimmern, wenn spaeter Linien fast auf der Flaeche liegen.
		polygonOffset: true,
		polygonOffsetFactor: 1,
		polygonOffsetUnits: 1,
		side: THREE.DoubleSide
	});

	threeMesh = new THREE.Mesh(threeGeometry, material);
}

// Hält Kamera und Renderer synchron mit der Fenstergröße.
function onWindowResize() {
	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(window.innerWidth, window.innerHeight);
	controls.handleResize();
	render();
}

// Die Animationsschleife laesst Controls und Darstellung pro Frame aktualisieren.
function animate() {
	requestAnimationFrame(animate);
	controls.update();
	render();
}

// Zeichnet die aktuelle Szene aus Sicht der Kamera.
function render() {
	renderer.render(scene, camera);
}
