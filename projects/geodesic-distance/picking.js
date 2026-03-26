"use strict";

function computeMarkerRadius() {
	let radius = 0.35 * surfaceGeometry.meanEdgeLength();
	return Math.min(Math.max(radius, 0.006), 0.02);
}

function onCanvasClick(event) {
	if (!surfaceMesh || !threeMesh) return;

	let rect = renderer.domElement.getBoundingClientRect();
	let x = event.clientX - rect.left;
	let y = event.clientY - rect.top;
	if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

	pointer.x = (x / rect.width) * 2 - 1;
	pointer.y = -(y / rect.height) * 2 + 1;
	raycaster.setFromCamera(pointer, camera);

	let hits = raycaster.intersectObject(threeMesh, false);
	if (hits.length === 0) return;

	let vertex = nearestTriangleVertex(hits[0]);
	if (vertex) selectVertex(vertex);
}

function nearestTriangleVertex(hit) {
	if (!hit || hit.faceIndex === undefined || !threeGeometry || !threeGeometry.index) return undefined;

	let faceOffset = 3 * hit.faceIndex;
	let triangle = [
		threeGeometry.index.array[faceOffset + 0],
		threeGeometry.index.array[faceOffset + 1],
		threeGeometry.index.array[faceOffset + 2]
	];

	let bestVertex = undefined;
	let bestDistance = Infinity;
	for (let index of triangle) {
		let vertex = surfaceMesh.vertices[index];
		let p = surfaceGeometry.positions[vertex];
		let dx = p.x - hit.point.x;
		let dy = p.y - hit.point.y;
		let dz = p.z - hit.point.z;
		let distance2 = dx * dx + dy * dy + dz * dz;

		if (distance2 < bestDistance) {
			bestDistance = distance2;
			bestVertex = vertex;
		}
	}

	return bestVertex;
}

function selectVertex(vertex) {
	if (!startVertex || endVertex) {
		clearSelection(true);
		startVertex = vertex;
		startMarker = createMarker(vertex, START_COLOR);
		scene.add(startMarker);

		delta.set(1, vertex.index, 0);
		currentPhi = distanceSolver.compute(delta);

		updateColors(currentPhi);
		updateIsolines(currentPhi);
		startElement.textContent = String(vertex.index);
		setStatus("Startpunkt gesetzt. Klicke jetzt den Zielpunkt.");
		let keep = [delta, distanceSolver.A, distanceSolver.F, currentPhi];
		if (distanceSolver.M) keep.push(distanceSolver.M);
		if (surfaceGeometry && surfaceGeometry.paperOperators) {
			keep.push(surfaceGeometry.paperOperators.d);
			keep.push(surfaceGeometry.paperOperators.M1);
			keep.push(surfaceGeometry.paperOperators.M0);
			keep.push(surfaceGeometry.paperOperators.L);
		}
		memoryManager.deleteExcept(keep);
		return;
	}

	endVertex = vertex;
	endMarker = createMarker(vertex, END_COLOR);
	scene.add(endMarker);

	updatePath(currentPhi);
	endElement.textContent = String(vertex.index);
	distanceElement.textContent = currentPhi.get(vertex.index, 0).toFixed(6);
	setStatus("Geodaetische Distanz berechnet.");
}

function createMarker(vertex, color) {
	let marker = new THREE.Mesh(
		new THREE.SphereGeometry(markerRadius, 18, 18),
		new THREE.MeshPhongMaterial({ color: color })
	);
	let center = surfaceGeometry.positions[vertex];
	marker.position.set(center.x, center.y, center.z);
	return marker;
}
