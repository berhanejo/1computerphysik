"use strict";

class SurfaceGeometryLite {
	constructor(mesh, positions, polygonSoup = undefined, normalizePositions = true) {
		this.mesh = mesh;
		this.positions = {};

		// Die Positionen werden ueber die Vertexobjekte adressiert, nicht ueber rohe Indizes.
		// Dadurch kann spaeter ueberall direkt mit Mesh-Elementen gearbeitet werden.
		for (let i = 0; i < positions.length; i++) {
			this.positions[this.mesh.vertices[i]] = positions[i];
		}

		if (normalizePositions) {
			// Zentriert und skaliert das Modell in einen gut sichtbaren Bereich.
			// Das veraendert nur die Darstellungseinheit, nicht die innere Struktur des Meshs.
			normalize(this.positions, mesh.vertices);
		}

		this.polygonFaces = [];
		this.facePolygon = new Map();
		this.buildPolygonData(polygonSoup);
	}

	buildPolygonData(polygonSoup) {
		// Diese Methode verbindet zwei Ebenen derselben Geometrie:
		// - polygonFaces: Originalflaechen aus der OBJ-Datei
		// - mesh.faces: triangulierte Teilflaechen fuer Halfedge, Laplace usw.
		let polygons = polygonSoup && polygonSoup.polygons ? polygonSoup.polygons : [];
		let triangleToPolygon = polygonSoup && polygonSoup.triangleToPolygon ? polygonSoup.triangleToPolygon : [];

		if (polygons.length === 0) {
			// Fallback: Falls keine Polygondaten vorhanden sind, behandelt jede Dreiecksface
			// sich selbst als "Polygonflaeche". Damit funktioniert dieselbe API auch fuer reine Dreiecksmeshes.
			for (let face of this.mesh.faces) {
				let vertices = Array.from(face.adjacentVertices());
				this.polygonFaces.push({ index: face.index, vertices: vertices, triangleFaces: [face] });
				this.facePolygon.set(face, this.polygonFaces[this.polygonFaces.length - 1]);
			}
			return;
		}

		this.polygonFaces = polygons.map((polygon, index) => ({
			index: index,
			vertices: polygon.map(vertexIndex => this.mesh.vertices[vertexIndex]),
			triangleFaces: []
		}));

		for (let face of this.mesh.faces) {
			// Jedes Dreieck weiss so spaeter, zu welchem Originalpolygon es gehoert.
			let polygonIndex = triangleToPolygon[face.index];
			let polygon = this.polygonFaces[polygonIndex];
			if (!polygon) continue;
			polygon.triangleFaces.push(face);
			this.facePolygon.set(face, polygon);
		}
	}

	vector(h) {
		// Ein Halfedge zeigt von h.vertex nach h.next.vertex.
		let a = this.positions[h.vertex];
		let b = this.positions[h.next.vertex];
		return b.minus(a);
	}

	length(e) {
		return this.vector(e.halfedge).norm();
	}

	meanEdgeLength() {
		let sum = 0;
		for (let e of this.mesh.edges) sum += this.length(e);
		return sum / this.mesh.edges.length;
	}

	area(f) {
		if (f.isBoundaryLoop()) return 0.0;

		// Die Mesh-Struktur selbst besteht weiterhin aus Dreiecken.
		// Deshalb ist die Standardflaeche hier die klassische Dreiecksformel:
		// A = 1/2 ||u x v||
		let u = this.vector(f.halfedge);
		let v = this.vector(f.halfedge.prev).negated();
		return 0.5 * u.cross(v).norm();
	}

	faceNormal(f) {
		if (f.isBoundaryLoop()) return undefined;

		// Die Richtung ergibt sich aus dem Kreuzprodukt zweier Kanten.
		// Das Ergebnis wird normiert, damit nur die Richtung und nicht die Flaechengroesse zaehlt.
		let u = this.vector(f.halfedge);
		let v = this.vector(f.halfedge.prev).negated();
		return u.cross(v).unit();
	}

	triangleGradient(f, u) {
		// Diese Funktion berechnet den Gradienten der Hitze u auf genau einer Dreiecksface.
		// Das ist die Standardformel der Heat Method auf triangulierten Flaechen.
		let h = f.halfedge;
		let a = h.vertex;
		let b = h.next.vertex;
		let c = h.prev.vertex;
		let pa = this.positions[a];
		let pb = this.positions[b];
		let pc = this.positions[c];
		let ua = u.get(a.index, 0);
		let ub = u.get(b.index, 0);
		let uc = u.get(c.index, 0);
		let N = this.faceNormal(f);
		let area = this.area(f);

		if (!N || area === 0) return new Vector();

		// eOppA, eOppB, eOppC sind jeweils die Kanten gegenueber der Vertices a, b, c.
		// In dieser Darstellung wird grad(u) direkt aus den Vertexwerten und der Geometrie aufgebaut.
		let eOppA = pc.minus(pb);
		let eOppB = pa.minus(pc);
		let eOppC = pb.minus(pa);
		return N.cross(eOppA).times(ua)
			.plus(N.cross(eOppB).times(ub))
			.plus(N.cross(eOppC).times(uc))
			.over(2 * area);
	}

	polygonArea(polygon) {
		// Die Flaeche eines Originalpolygons wird als Summe der Flaechen seiner Teil-Dreiecke berechnet.
		let area = 0.0;
		for (let face of polygon.triangleFaces) {
			area += this.area(face);
		}
		return area;
	}

	polygonGradient(polygon, u) {
		// Fuer die Richtung des Polygon-Gradienten mitteln wir die Dreiecksgradienten flaechengwichtet.
		// Das ist anschaulich: grosse Teilflaechen tragen staerker zur lokalen Hauptrichtung bei als kleine.
		let weightedGradient = new Vector();
		let totalArea = 0.0;

		for (let face of polygon.triangleFaces) {
			let area = this.area(face);
			if (!(area > 0)) continue;
			weightedGradient.incrementBy(this.triangleGradient(face, u).times(area));
			totalArea += area;
		}

		if (!(totalArea > 0)) return new Vector();
		return weightedGradient.over(totalArea);
	}

	// Fuer Polygonflaechen verwenden wir die Energiedichte sqrt(u_f^T L_f u_f / A_f)
	// und erhalten u_f^T L_f u_f hier als Summe A_t * |grad u|^2 der Fan-Triangulierung.
	polygonGradientNorm(polygon, u) {
		// Diese Funktion ist die direkteste Bruecke zur Formel aus dem Paper:
		// |grad u|_f ~= sqrt((u_f^T L_f u_f) / A_f)
		//
		// In dieser vereinfachten Implementierung wird u_f^T L_f u_f nicht als explizite Matrix
		// L_f aufgebaut, sondern als Energie der Teil-Dreiecke ausgewertet:
		// Summe_t A_t * |grad u|_t^2
		//
		// Das haelt den Code lesbar und erlaubt dennoch eine polygonbewusste Norm pro Originalflaeche.
		let totalArea = this.polygonArea(polygon);
		if (!(totalArea > 0)) return 0.0;

		let energy = 0.0;
		for (let face of polygon.triangleFaces) {
			let area = this.area(face);
			if (!(area > 0)) continue;
			let grad = this.triangleGradient(face, u);
			let norm = grad.norm();
			energy += area * norm * norm;
		}

		return Math.sqrt(energy / totalArea);
	}

	vertexNormalEquallyWeighted(v) {
		// Mittelt die angrenzenden Face-Normalen. Das ist fuer Visualisierung meist ausreichend
		// und erzeugt eine weich schattierte Oberflaeche.
		let n = new Vector();
		for (let f of v.adjacentFaces()) {
			n.incrementBy(this.faceNormal(f));
		}
		if (n.norm() > 0) n.normalize();
		return n;
	}

	cotan(h) {
		if (h.onBoundary) return 0.0;

		// Der Cotangent-Gewichtsterm ist die Standarddiskretisierung des Laplace-Beltrami-Operators
		// auf triangulierten Flaechen.
		let u = this.vector(h.prev).negated();
		let v = this.vector(h.next);
		let crossNorm = u.cross(v).norm();
		if (crossNorm === 0) return 0.0;
		return u.dot(v) / crossNorm;
	}

	barycentricDualArea(v) {
		// Jede angrenzende Dreiecksface traegt ein Drittel ihrer Flaeche zur Vertex-Masse bei.
		let area = 0.0;
		for (let f of v.adjacentFaces()) area += this.area(f) / 3.0;
		return area;
	}

	laplaceMatrix() {
		// Baut die globale Laplace-Matrix A.
		// Sie koppelt benachbarte Vertices ueber Cotan-Gewichte.
		let V = this.mesh.vertices.length;
		let T = new Triplet(V, V);
		let diagonal = new Array(V).fill(1e-8);

		for (let e of this.mesh.edges) {
			let h = e.halfedge;
			let i = h.vertex.index;
			let j = h.twin.vertex.index;
			let w = 0.5 * (this.cotan(h) + this.cotan(h.twin));
			if (i === j) continue;

			// Off-Diagonale: Nachbarn werden negativ gekoppelt.
			T.addEntry(-w, i, j);
			T.addEntry(-w, j, i);

			// Diagonale: sammelt die Summe der zugehoerigen Gewichte.
			diagonal[i] += w;
			diagonal[j] += w;
		}

		for (let i = 0; i < V; i++) {
			T.addEntry(diagonal[i], i, i);
		}

		return SparseMatrix.fromTriplet(T);
	}

	massMatrix() {
		// Die Massenmatrix M ist hier diagonal und speichert pro Vertex eine Flaecheneinheit.
		// In der Heat Method steht sie im Waermefluss-Schritt F = M + tA.
		let V = this.mesh.vertices.length;
		let T = new Triplet(V, V);
		for (let v of this.mesh.vertices) {
			T.addEntry(this.barycentricDualArea(v), v.index, v.index);
		}
		return SparseMatrix.fromTriplet(T);
	}
}

function normalize(positions, vertices, rescale = true) {
	// 1. Schwerpunkt bestimmen
	let cm = new Vector();
	for (let v of vertices) cm.incrementBy(positions[v]);
	cm.divideBy(vertices.length);

	// 2. Modell um den Ursprung zentrieren und maximalen Radius messen
	let radius = 0.0;
	for (let v of vertices) {
		let p = positions[v];
		p.decrementBy(cm);
		radius = Math.max(radius, p.norm());
	}

	// 3. Optional auf Einheitsradius skalieren
	if (rescale && radius > 0) {
		for (let v of vertices) positions[v].divideBy(radius);
	}
}
