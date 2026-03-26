"use strict";

init();
animate();

function init() {
	let container = document.createElement("div");
	document.body.appendChild(container);

	initRenderer(container);
	initCamera();
	initScene();
	initLights();
	initControls();
	updateSolverModeUI();
	addEventListeners();
	loadMeshFromText(small_bunny, "small_bunny.obj");
}

function addEventListeners() {
	loadButton.addEventListener("click", function() {
		fileInput.click();
	});

	resetButton.addEventListener("click", function() {
		clearSelection(true);
	});

	modeButton.addEventListener("click", function() {
		currentSolverMode = nextSolverMode(currentSolverMode);

		updateSolverModeUI();

		if (surfaceGeometry) {
			distanceSolver = new SurfaceDistanceSolver(surfaceGeometry, currentSolverMode);
			clearSelection(true);
			setStatus("Solver-Modus gewechselt. Klicke einen Startpunkt auf dem Mesh.");
		}
	});

	fileInput.addEventListener("change", function() {
		let file = fileInput.files[0];
		if (!file) return;
		if (!file.name.endsWith(".obj")) {
			alert("Please load an OBJ file.");
			fileInput.value = "";
			return;
		}

		let reader = new FileReader();
		reader.onload = function() {
			loadMeshFromText(reader.result, file.name);
			fileInput.value = "";
		};
		reader.onerror = function() {
			alert("Unable to load OBJ file.");
		};
		reader.readAsText(file);
	});

	renderer.domElement.addEventListener("click", onCanvasClick, false);
	window.addEventListener("resize", onWindowResize, false);
}

function loadMeshFromText(text, meshName) {
	let polygonSoup = SurfaceOBJIO.readOBJ(text);
	let nextMesh = new SurfaceMeshLite();
	if (!nextMesh.build(polygonSoup)) {
		alert("Unable to build a valid surface mesh from this OBJ.");
		return;
	}

	clearRenderedMesh();
	memoryManager.deleteExcept([]);

	surfaceMesh = nextMesh;
	surfaceGeometry = new SurfaceGeometryLite(surfaceMesh, polygonSoup["v"], polygonSoup);
	distanceSolver = new SurfaceDistanceSolver(surfaceGeometry, currentSolverMode);
	delta = DenseMatrix.zeros(surfaceMesh.vertices.length, 1);
	markerRadius = computeMarkerRadius();

	initThreeMesh();
	scene.add(threeMesh);

	meshNameElement.textContent = meshName;
	clearSelection(false);
	setStatus("Klicke einen Startpunkt auf dem Mesh.");
}

function updateSolverModeUI() {
	if (!modeElement || !modeButton) return;

	if (currentSolverMode === SOLVER_MODE_TRIANGULATED) {
		modeElement.textContent = "Trianguliert";
		modeButton.textContent = "Polygon-Norm";
		return;
	}

	if (currentSolverMode === SOLVER_MODE_POLYGONAL) {
		modeElement.textContent = "Polygon-Norm";
		modeButton.textContent = "Polygon-Paper";
		return;
	}

	modeElement.textContent = "Polygon-Paper";
	modeButton.textContent = "Trianguliert";
}

function nextSolverMode(mode) {
	if (mode === SOLVER_MODE_TRIANGULATED) return SOLVER_MODE_POLYGONAL;
	if (mode === SOLVER_MODE_POLYGONAL) return SOLVER_MODE_POLYGONAL_PAPER;
	return SOLVER_MODE_TRIANGULATED;
}

function clearRenderedMesh() {
	if (threeMesh) scene.remove(threeMesh);
	if (isolinesMesh) {
		scene.remove(isolinesMesh);
		isolinesMesh = undefined;
	}
	if (pathMesh) {
		scene.remove(pathMesh);
		pathMesh = undefined;
	}
	if (startMarker) {
		scene.remove(startMarker);
		startMarker = undefined;
	}
	if (endMarker) {
		scene.remove(endMarker);
		endMarker = undefined;
	}
}

function clearSelection(resetColors) {
	startVertex = undefined;
	endVertex = undefined;
	currentPhi = undefined;
	maxPhi = 0.0;

	if (startMarker) {
		scene.remove(startMarker);
		startMarker = undefined;
	}
	if (endMarker) {
		scene.remove(endMarker);
		endMarker = undefined;
	}
	if (isolinesMesh) scene.remove(isolinesMesh);
	if (pathMesh) scene.remove(pathMesh);

	if (delta) {
		for (let i = 0; i < delta.nRows(); i++) {
			delta.set(0, i, 0);
		}
	}

	startElement.textContent = "-";
	endElement.textContent = "-";
	distanceElement.textContent = "-";

	if (resetColors && threeGeometry) {
		updateColors(undefined);
		render();
	}
}

function setStatus(text) {
	statusElement.textContent = text;
}
