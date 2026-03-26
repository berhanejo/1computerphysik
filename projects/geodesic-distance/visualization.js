"use strict";

function updateColors(phi) {
	// maxPhi dient als obere Grenze fuer das spaetere Farbmapping und fuer die Isolinienabstaende.
	maxPhi = 0.0;
	if (phi) {
		for (let i = 0; i < phi.nRows(); i++) {
			maxPhi = Math.max(maxPhi, phi.get(i, 0));
		}
	}

	for (let v of surfaceMesh.vertices) {
		let i = v.index;
		let color = DEFAULT_COLOR;

		if (phi && maxPhi > 0) {
			// Jeder Vertex erhaelt eine Farbe entsprechend seines Distanzwerts phi(i).
			// Das Distanzfeld selbst wird also nicht als Textur gespeichert,
			// sondern direkt als Vertexfarbe in den GPU-Buffer geschrieben.
			color = colormap(phi.get(i, 0), 0, maxPhi, hot);
		}

		colors[3 * i + 0] = color.x;
		colors[3 * i + 1] = color.y;
		colors[3 * i + 2] = color.z;
	}

	threeGeometry.attributes.color.needsUpdate = true;
}

function updateIsolines(phi) {
	// Isolinien verbinden Punkte gleicher Distanz zum Startpunkt.
	// Auf einer Heatmap sind das die "Hoehenlinien" der Funktion phi.
	if (!isolinesMesh) {
		isolinesMesh = new THREE.LineSegments(
			new THREE.BufferGeometry(),
			new THREE.LineBasicMaterial({ color: 0x111827 })
		);
	}

	let spacing = maxPhi / ISOLINE_COUNT;
	if (!(spacing > 0)) {
		isolinesMesh.geometry.addAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
		if (!scene.children.includes(isolinesMesh)) scene.add(isolinesMesh);
		return;
	}

	let positions = [];
	for (let f of surfaceMesh.faces) {
		let segment = [];
		for (let h of f.adjacentHalfedges()) {
			let v1 = h.vertex;
			let v2 = h.twin.vertex;
			let d1 = phi.get(v1.index, 0);
			let d2 = phi.get(v2.index, 0);
			let r1 = Math.floor(d1 / spacing);
			let r2 = Math.floor(d2 / spacing);
			if (r1 === r2 || d1 === d2) continue;

			// Schneidet eine Isolinie die Kante (v1, v2), dann liegt ihr Schnittpunkt
			// per linearer Interpolation zwischen den beiden Endpunkten.
			let level = Math.max(r1, r2) * spacing;
			let lambda = (level - d1) / (d2 - d1);
			let p1 = surfaceGeometry.positions[v1];
			let p2 = surfaceGeometry.positions[v2];
			let p = p1.plus(p2.minus(p1).times(lambda));
			segment.push(p);
		}

		if (segment.length === 2) {
			for (let point of segment) {
				positions.push(point.x, point.y, point.z);
			}
		}
	}

	isolinesMesh.geometry.addAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
	if (!scene.children.includes(isolinesMesh)) scene.add(isolinesMesh);
}

function updatePath(phi) {
	if (!startVertex || !endVertex || !phi) return;

	// Der sichtbare Pfad ist hier kein exakter kontinuierlicher Geodaeten-Integrator,
	// sondern ein diskreter Vertexpfad, der dem Gefaelle des Distanzfelds folgt.
	if (!pathMesh) {
		pathMesh = new THREE.Line(
			new THREE.BufferGeometry(),
			new THREE.LineBasicMaterial({ color: END_COLOR, linewidth: 3 })
		);
	}

	let pathVertices = tracePath(startVertex, endVertex, phi);
	if (pathVertices.length < 2) return;
	let pathPositions = [];
	for (let vertex of pathVertices) {
		let p = surfaceGeometry.positions[vertex];
		pathPositions.push(p.x, p.y, p.z);
	}

	pathMesh.geometry.addAttribute("position", new THREE.BufferAttribute(new Float32Array(pathPositions), 3));
	if (!scene.children.includes(pathMesh)) scene.add(pathMesh);
}

function tracePath(source, target, phi) {
	// Idee:
	// Vom Ziel aus laufen wir immer zum Nachbarvertex mit kleinerem phi-Wert.
	// Weil phi die Distanz zum Startpunkt approximiert, fuehrt das schrittweise "bergab" zum Start.
	let path = [target];
	let current = target;
	let visited = new Set([target.index]);
	let tolerance = 1e-8;

	for (let step = 0; step < surfaceMesh.vertices.length && current !== source; step++) {
		let bestNeighbor = undefined;
		let bestValue = phi.get(current.index, 0);

		for (let neighbor of pathNeighbors(current)) {
			let value = phi.get(neighbor.index, 0);

			// tolerance verhindert, dass numerisches Rauschen zu instabilem Hin-und-Her fuehrt.
			if (value + tolerance < bestValue) {
				bestValue = value;
				bestNeighbor = neighbor;
			}
		}

		if (!bestNeighbor || visited.has(bestNeighbor.index)) break;
		path.push(bestNeighbor);
		visited.add(bestNeighbor.index);
		current = bestNeighbor;
	}

	// Den Startpunkt nur dann anhaengen, wenn er wirklich ueber gueltige Surface-Nachbarschaften erreicht wurde.
	// Sonst wuerde am Ende eine gerade 3D-Luftlinie zum Start entstehen.
	if (path[path.length - 1] === source) {
		path.reverse();
		return path;
	}

	path.reverse();
	return path;
}

function pathNeighbors(vertex) {
	// Im Polygon-Modus duerfen keine internen Hilfsdiagonalen der Fan-Triangulierung benutzt werden,
	// da diese bei nicht-planaren Polygonflaechen sichtbar "durch die Luft" gehen koennen.
	// Deshalb folgen wir dort nur den originalen Polygonrandkanten.
	if (currentSolverMode === SOLVER_MODE_TRIANGULATED) {
		return vertex.adjacentVertices();
	}

	return polygonBoundaryNeighbors(vertex);
}

function polygonBoundaryNeighbors(vertex) {
	let neighbors = [];
	let seen = new Set();

	for (let polygon of surfaceGeometry.polygonFaces) {
		let vertices = polygon.vertices;
		let index = vertices.indexOf(vertex);
		if (index < 0) continue;

		let previous = vertices[(index + vertices.length - 1) % vertices.length];
		let next = vertices[(index + 1) % vertices.length];

		if (!seen.has(previous.index)) {
			seen.add(previous.index);
			neighbors.push(previous);
		}

		if (!seen.has(next.index)) {
			seen.add(next.index);
			neighbors.push(next);
		}
	}

	return neighbors;
}
