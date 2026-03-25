"use strict";

class SurfaceOBJIO {
	// Akzeptiert sowohl reinen OBJ-Text als auch eingebettete JS-Strings aus Demo-Dateien.
	static normalizeOBJInput(input) {
		let text = input.replace(/^\uFEFF/, "").trim();
		let templateLiteralMatch = text.match(/^(?:let|const|var)\s+[A-Za-z_$][\w$]*\s*=\s*`([\s\S]*)`\s*;?\s*$/);
		if (templateLiteralMatch) return templateLiteralMatch[1];

		let quotedStringMatch = text.match(/^(?:let|const|var)\s+[A-Za-z_$][\w$]*\s*=\s*(["'])([\s\S]*)\1\s*;?\s*$/);
		if (quotedStringMatch) return quotedStringMatch[2];

		return input;
	}

	// Entfernt doppelte Nachbarn in einer Polygonkante und verwirft zu kleine Polygone.
	static sanitizePolygon(indices) {
		// Beispiel:
		// [4, 4, 7, 9, 9] -> [4, 7, 9]
		// [2, 5, 2] bleibt erhalten, weil das ein Dreieck mit drei Eintraegen ist.
		let polygon = [];
		for (let index of indices) {
			if (polygon.length > 0 && polygon[polygon.length - 1] === index) continue;
			polygon.push(index);
		}

		// Manche OBJ-Dateien wiederholen am Ende noch einmal den ersten Vertex.
		// Fuer die interne Darstellung soll die Flaeche nur einmal zyklisch geschlossen sein.
		if (polygon.length > 1 && polygon[0] === polygon[polygon.length - 1]) {
			polygon.pop();
		}

		return polygon.length >= 3 ? polygon : undefined;
	}

	// Fan-Triangulierung: Das Polygon [v0, v1, v2, v3] wird zu (v0, v1, v2) und (v0, v2, v3).
	static triangulatePolygon(polygon, polygonIndex, indices, triangleToPolygon) {
		// Diese Triangulierung dient hier als Hilfsdarstellung:
		// - Rendering in Three.js erwartet Dreiecke
		// - die aktuelle Halfedge-Struktur wird weiterhin aus Dreiecken aufgebaut
		// - zusaetzlich behalten wir aber die Original-Polygonflaechen
		for (let i = 1; i < polygon.length - 1; i++) {
			let a = polygon[0];
			let b = polygon[i];
			let c = polygon[i + 1];
			if (a === b || b === c || c === a) continue;
			indices.push(a, b, c);
			triangleToPolygon.push(polygonIndex);
		}
	}

	static rebuildTriangulation(polygonSoup) {
		// Aus den erhaltenen Polygonen wird die Dreiecksansicht jederzeit neu erzeugt.
		// Dadurch koennen Polygon- und Dreiecksdaten parallel existieren:
		// - polygons: Originalflaechen fuer die spaetere polygonbewusste Logik
		// - f: triangulierte Indizes fuer Mesh-Aufbau und Rendering
		// - triangleToPolygon: Zuordnung jedes Dreiecks zu seiner Originalflaeche
		let indices = [];
		let triangleToPolygon = [];
		for (let i = 0; i < polygonSoup.polygons.length; i++) {
			SurfaceOBJIO.triangulatePolygon(polygonSoup.polygons[i], i, indices, triangleToPolygon);
		}

		return {
			"v": polygonSoup["v"],
			"polygons": polygonSoup["polygons"],
			"f": indices,
			"triangleToPolygon": triangleToPolygon
		};
	}

	static weldVertices(polygonSoup) {
		// OBJ-Dateien enthalten haeufig mehrere Vertex-Eintraege an exakt derselben Position.
		// Fuer Distanzberechnung und Nachbarschaften wollen wir solche Duplikate verschmelzen.
		let positions = polygonSoup["v"];
		let polygons = polygonSoup["polygons"];
		let weldedPositions = [];
		let remap = new Array(positions.length);
		let positionToIndex = new Map();

		for (let i = 0; i < positions.length; i++) {
			let position = positions[i];
			let key = `${position.x}|${position.y}|${position.z}`;
			let weldedIndex = positionToIndex.get(key);
			if (weldedIndex === undefined) {
				weldedIndex = weldedPositions.length;
				positionToIndex.set(key, weldedIndex);
				weldedPositions.push(position);
			}

			remap[i] = weldedIndex;
		}

		let weldedPolygons = [];
		for (let polygon of polygons) {
			// Jede Originalflaeche wird auf die verschmolzenen Vertex-Indizes umgeschrieben.
			let remapped = polygon.map(index => remap[index]);
			remapped = SurfaceOBJIO.sanitizePolygon(remapped);
			if (!remapped) continue;
			weldedPolygons.push(remapped);
		}

		return SurfaceOBJIO.removeNonManifoldPolygons({
			"v": weldedPositions,
			"polygons": weldedPolygons
		});
	}

	static removeNonManifoldPolygons(polygonSoup) {
		// Ziel:
		// Ein robustes Flaechenmodell, bei dem keine Kante von mehr als zwei Flaechen benutzt wird.
		// Da der Rest des Projekts intern weiter mit Dreiecken arbeitet, pruefen wir Konflikte
		// auf der triangulierten Hilfsdarstellung jeder Polygonflaeche.
		let manifoldPolygons = [];
		let edgeFaceCount = new Map();
		let seenTriangles = new Set();

		for (let polygon of polygonSoup["polygons"]) {
			let triangles = [];
			SurfaceOBJIO.triangulatePolygon(polygon, 0, triangles, []);

			let triangleKeys = [];
			let edgeKeys = [];
			let hasConflict = false;

			for (let i = 0; i < triangles.length; i += 3) {
				let a = triangles[i];
				let b = triangles[i + 1];
				let c = triangles[i + 2];

				// Doppelte Dreiecke bedeuten, dass zwei Flaechen geometrisch dieselbe Teilflaeche belegen.
				let triangleKey = [a, b, c].sort((x, y) => x - y).join(",");
				if (seenTriangles.has(triangleKey)) {
					hasConflict = true;
					break;
				}
				triangleKeys.push(triangleKey);

				let triangle = [a, b, c];
				for (let j = 0; j < 3; j++) {
					let u = triangle[j];
					let v = triangle[(j + 1) % 3];
					if (u > v) [u, v] = [v, u];
					let key = `${u},${v}`;

					// Klassische Manifold-Bedingung: maximal zwei Flaechen pro ungerichteter Kante.
					if ((edgeFaceCount.get(key) || 0) >= 2) {
						hasConflict = true;
						break;
					}
					edgeKeys.push(key);
				}

				if (hasConflict) break;
			}

			if (hasConflict) continue;
			for (let key of triangleKeys) seenTriangles.add(key);
			for (let key of edgeKeys) {
				edgeFaceCount.set(key, (edgeFaceCount.get(key) || 0) + 1);
			}
			manifoldPolygons.push(polygon);
		}

		return SurfaceOBJIO.rebuildTriangulation({
			"v": polygonSoup["v"],
			"polygons": manifoldPolygons
		});
	}

	static compactMesh(polygonSoup) {
		// Nach dem Entfernen problematischer Flaechen bleiben oft unbenutzte Vertices uebrig.
		// Diese Funktion baut eine kompakte Vertexliste und remappt alle Polygonindizes.
		let used = new Set();
		for (let polygon of polygonSoup["polygons"]) {
			for (let index of polygon) used.add(index);
		}

		let positions = [];
		let remap = new Map();
		for (let i = 0; i < polygonSoup["v"].length; i++) {
			if (!used.has(i)) continue;
			remap.set(i, positions.length);
			positions.push(polygonSoup["v"][i]);
		}

		let polygons = [];
		for (let polygon of polygonSoup["polygons"]) {
			let remapped = polygon.map(index => remap.get(index));
			remapped = SurfaceOBJIO.sanitizePolygon(remapped);
			if (!remapped) continue;
			polygons.push(remapped);
		}

		return SurfaceOBJIO.rebuildTriangulation({ "v": positions, "polygons": polygons });
	}

	static removeProblemVertices(polygonSoup) {
		// Manche OBJ-Dateien sind topologisch fast gueltig, enthalten aber einzelne Vertices,
		// an denen die lokale Nachbarschaft nicht sauber als Fan umlaeuft.
		// Dann versucht diese Schleife, problematische Vertices indirekt zu entfernen,
		// indem betroffene Flaechen verworfen und die Daten neu verdichtet werden.
		for (let iteration = 0; iteration < 8; iteration++) {
			let mesh = new SurfaceMeshLite();
			if (mesh.build(polygonSoup)) return polygonSoup;

			let adjacentFaces = new Map();
			for (let v of mesh.vertices) adjacentFaces.set(v, 0);
			for (let f of mesh.faces) {
				for (let v of f.adjacentVertices()) {
					adjacentFaces.set(v, adjacentFaces.get(v) + 1);
				}
			}
			for (let b of mesh.boundaries) {
				for (let v of b.adjacentVertices()) {
					adjacentFaces.set(v, adjacentFaces.get(v) + 1);
				}
			}

			let badVertices = new Set();
			for (let i = 0; i < mesh.vertices.length; i++) {
				let v = mesh.vertices[i];

				// Bei einer sauberen 2-Mannigfaltigkeit stimmt die Zahl der lokalen Nachbarflaechen
				// mit dem Vertex-Grad ueberein. Abweichungen markieren einen Problemvertex.
				if (adjacentFaces.get(v) !== v.degree()) badVertices.add(i);
			}

			if (badVertices.size === 0) return polygonSoup;

			let polygons = [];
			for (let polygon of polygonSoup["polygons"]) {
				let hasBadVertex = false;
				for (let index of polygon) {
					if (badVertices.has(index)) {
						hasBadVertex = true;
						break;
					}
				}

				if (!hasBadVertex) polygons.push(polygon);
			}

			polygonSoup = SurfaceOBJIO.compactMesh({ "v": polygonSoup["v"], "polygons": polygons });
		}

		return polygonSoup;
	}

	static readOBJ(input) {
		// Ergebnis dieser Funktion:
		// - v: kompakte Vertexpositionen
		// - polygons: Original-Polygonflaechen aus der OBJ-Datei
		// - f: triangulierte Dreiecke derselben Flaechen
		// - triangleToPolygon: Zuordnung Dreieck -> Originalpolygon
		let positions = [];
		let polygons = [];
		let lines = SurfaceOBJIO.normalizeOBJInput(input).split("\n");

		for (let line of lines) {
			line = line.trim();
			if (line.length === 0 || line.startsWith("#")) continue;

			let tokens = line.split(/\s+/);
			let identifier = tokens[0];
			if (identifier === "v") {
				// Vertexzeilen legen Punkte im 3D-Raum an.
				positions.push(new Vector(parseFloat(tokens[1]), parseFloat(tokens[2]), parseFloat(tokens[3])));
			} else if (identifier === "f") {
				// Facezeilen enthalten eine variable Anzahl von Vertexindizes.
				// Genau diese Variabilitaet erlaubt OBJ-Polygone mit 3, 4, 5, ... Ecken.
				let polygon = [];
				for (let i = 1; i < tokens.length; i++) {
					let index = parseInt(tokens[i].split("/")[0], 10);
					if (isNaN(index)) continue;

					// OBJ verwendet 1-basierte Indizes; negative Indizes referenzieren vom Ende aus.
					polygon.push(index > 0 ? index - 1 : positions.length + index);
				}

				polygon = SurfaceOBJIO.sanitizePolygon(polygon);
				if (polygon) polygons.push(polygon);
			}
		}

		let polygonSoup = SurfaceOBJIO.weldVertices({ "v": positions, "polygons": polygons });
		return SurfaceOBJIO.removeProblemVertices(polygonSoup);
	}
}
