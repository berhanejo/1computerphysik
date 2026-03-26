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
		this.paperLambda = 2.0;
		this.paperOperators = this.buildPaperOperators(this.paperLambda);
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

	buildPaperOperators(lambda = 2.0) {
		// Dieser Operatorblock entspricht der algebraischen Struktur aus Alexa/Wardetzky:
		// - d: Coboundary auf den orientierten Polygon-Halfedges
		// - M1: inneres Produkt auf 1-Formen, blockweise pro Polygonflaeche
		// - M0: diagonales inneres Produkt auf 0-Formen
		// - L = d^T M1 d: schwacher polygonaler Laplace-Operator
		let vertexCount = this.mesh.vertices.length;
		let totalHalfedges = 0;
		for (let polygon of this.polygonFaces) {
			totalHalfedges += polygon.vertices.length;
		}

		let dTriplet = new Triplet(totalHalfedges, vertexCount);
		let m1Triplet = new Triplet(totalHalfedges, totalHalfedges);
		let m0Triplet = new Triplet(vertexCount, vertexCount);
		let vertexMass = new Array(vertexCount).fill(0.0);
		let halfedgeOffset = 0;

		for (let polygon of this.polygonFaces) {
			let local = this.buildPaperPolygonData(polygon, halfedgeOffset, lambda);
			polygon.paper = local;

			for (let row = 0; row < local.size; row++) {
				let edge = local.edges[row];
				dTriplet.addEntry(-1, halfedgeOffset + row, edge.from.index);
				dTriplet.addEntry(1, halfedgeOffset + row, edge.to.index);

				for (let col = 0; col < local.size; col++) {
					let value = local.Mf[row][col];
					if (Math.abs(value) > 1e-12) {
						m1Triplet.addEntry(value, halfedgeOffset + row, halfedgeOffset + col);
					}
				}
			}

			let share = local.area / local.size;
			for (let vertex of polygon.vertices) {
				vertexMass[vertex.index] += share;
			}

			halfedgeOffset += local.size;
		}

		for (let i = 0; i < vertexCount; i++) {
			m0Triplet.addEntry(Math.max(vertexMass[i], 1e-8), i, i);
		}

		let d = SparseMatrix.fromTriplet(dTriplet);
		let M1 = SparseMatrix.fromTriplet(m1Triplet);
		let M0 = SparseMatrix.fromTriplet(m0Triplet);
		let L = d.transpose().timesSparse(M1).timesSparse(d);

		// Numerische Regularisierung analog zum triangulierten Modus.
		let regularization = new Triplet(vertexCount, vertexCount);
		for (let i = 0; i < vertexCount; i++) {
			regularization.addEntry(1e-8, i, i);
		}
		L.incrementBy(SparseMatrix.fromTriplet(regularization));

		return {
			d: d,
			M1: M1,
			M0: M0,
			L: L
		};
	}

	buildPaperPolygonData(polygon, halfedgeOffset, lambda) {
		// Lokale Konstruktion pro Polygonflaeche nach Abschnitt 3/4 des Papers:
		// 1. zentrierte Polygonkoordinaten
		// 2. E und B aufbauen
		// 3. Vektorarea und maximale Projektion bestimmen
		// 4. Projektor auf den Kern von Ebar^T berechnen
		// 5. Mf = M~f + lambda * P_null zusammensetzen
		let vertices = polygon.vertices;
		let size = vertices.length;
		let center = new Vector();
		for (let vertex of vertices) {
			center.incrementBy(this.positions[vertex]);
		}
		center.divideBy(size);

		let x = [];
		for (let vertex of vertices) {
			x.push(this.positions[vertex].minus(center));
		}

		let edges = [];
		let E = createMatrix(size, 3);
		let B = createMatrix(size, 3);
		for (let i = 0; i < size; i++) {
			let from = vertices[i];
			let to = vertices[(i + 1) % size];
			let xi = x[i];
			let xj = x[(i + 1) % size];
			let edge = xj.minus(xi);
			let midpoint = xi.plus(xj).times(0.5);

			edges.push({ from: from, to: to });
			setMatrixRow(E, i, edge);
			setMatrixRow(B, i, midpoint);
		}

		let A = multiplyTransposeTimes(E, B);
		let areaVector = new Vector(-A[1][2], A[0][2], -A[0][1]);
		let area = areaVector.norm();

		if (!(area > 0)) {
			let Mf = identityMatrix(size);
			return {
				offset: halfedgeOffset,
				size: size,
				edges: edges,
				area: 1e-8,
				Mf: Mf,
				localL: buildWeakLocalLaplacian(Mf)
			};
		}

		let normal = areaVector.unit();
		let tangent = buildTangentBasis(normal);

		let xBar = x.map(position => position.minus(normal.times(position.dot(normal))));
		let Ebar2 = createMatrix(size, 2);
		for (let i = 0; i < size; i++) {
			let edge = xBar[(i + 1) % size].minus(xBar[i]);
			Ebar2[i][0] = edge.dot(tangent.t1);
			Ebar2[i][1] = edge.dot(tangent.t2);
		}

		let gram = multiplyTransposeTimes(Ebar2, Ebar2);
		let gramInverse = invert2x2(gram);
		let projector = buildKernelProjector(Ebar2, gramInverse);

		let Mtilde = outerScaled(B, 1 / area);
		let Mf = addMatrices(Mtilde, scaleMatrix(projector, lambda));

		return {
			offset: halfedgeOffset,
			size: size,
			edges: edges,
			area: area,
			Mf: Mf,
			localL: buildWeakLocalLaplacian(Mf)
		};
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

	paperOperatorsData() {
		return this.paperOperators;
	}

	paperGradientNorm(polygon, u) {
		// Exakte Heat-Method-Norm fuer Polygonflaechen:
		// |grad u|_f = sqrt( u_f^T L_f u_f / A_f )
		let local = polygon.paper;
		if (!local || !(local.area > 0)) return 0.0;

		let values = DenseMatrix.zeros(local.size, 1);
		for (let i = 0; i < local.size; i++) {
			values.set(u.get(polygon.vertices[i].index, 0), i, 0);
		}

		let energy = quadraticForm(local.localL, values);
		return Math.sqrt(Math.max(energy, 0.0) / local.area);
	}

	paperNormalizedOneForm(polygon, u) {
		// alpha = du / |grad u|_f auf den orientierten Rand-Halfedges der Polygonflaeche
		let local = polygon.paper;
		let alpha = DenseMatrix.zeros(local.size, 1);
		if (!local) return alpha;

		let norm = this.paperGradientNorm(polygon, u);
		if (!(norm > 0)) return alpha;

		for (let i = 0; i < local.size; i++) {
			let from = local.edges[i].from.index;
			let to = local.edges[i].to.index;
			alpha.set((u.get(to, 0) - u.get(from, 0)) / norm, i, 0);
		}

		return alpha;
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

function createMatrix(rows, cols) {
	let matrix = new Array(rows);
	for (let i = 0; i < rows; i++) {
		matrix[i] = new Array(cols).fill(0.0);
	}
	return matrix;
}

function identityMatrix(size) {
	let matrix = createMatrix(size, size);
	for (let i = 0; i < size; i++) matrix[i][i] = 1.0;
	return matrix;
}

function setMatrixRow(matrix, row, vector) {
	matrix[row][0] = vector.x;
	matrix[row][1] = vector.y;
	matrix[row][2] = vector.z;
}

function multiplyTransposeTimes(A, B) {
	let rows = A.length;
	let cols = A[0].length;
	let resultCols = B[0].length;
	let result = createMatrix(cols, resultCols);

	for (let i = 0; i < cols; i++) {
		for (let j = 0; j < resultCols; j++) {
			let sum = 0.0;
			for (let r = 0; r < rows; r++) {
				sum += A[r][i] * B[r][j];
			}
			result[i][j] = sum;
		}
	}

	return result;
}

function outerScaled(A, scale) {
	let rows = A.length;
	let result = createMatrix(rows, rows);

	for (let i = 0; i < rows; i++) {
		for (let j = 0; j < rows; j++) {
			let sum = 0.0;
			for (let k = 0; k < A[0].length; k++) {
				sum += A[i][k] * A[j][k];
			}
			result[i][j] = scale * sum;
		}
	}

	return result;
}

function addMatrices(A, B) {
	let result = createMatrix(A.length, A[0].length);
	for (let i = 0; i < A.length; i++) {
		for (let j = 0; j < A[0].length; j++) {
			result[i][j] = A[i][j] + B[i][j];
		}
	}
	return result;
}

function scaleMatrix(A, scale) {
	let result = createMatrix(A.length, A[0].length);
	for (let i = 0; i < A.length; i++) {
		for (let j = 0; j < A[0].length; j++) {
			result[i][j] = scale * A[i][j];
		}
	}
	return result;
}

function invert2x2(A) {
	let det = A[0][0] * A[1][1] - A[0][1] * A[1][0];
	if (Math.abs(det) < 1e-12) {
		return [[1.0, 0.0], [0.0, 1.0]];
	}

	let invDet = 1.0 / det;
	return [
		[invDet * A[1][1], -invDet * A[0][1]],
		[-invDet * A[1][0], invDet * A[0][0]]
	];
}

function buildKernelProjector(E2, gramInverse) {
	let rows = E2.length;
	let projector = identityMatrix(rows);

	for (let i = 0; i < rows; i++) {
		for (let j = 0; j < rows; j++) {
			let value = 0.0;
			for (let a = 0; a < 2; a++) {
				for (let b = 0; b < 2; b++) {
					value += E2[i][a] * gramInverse[a][b] * E2[j][b];
				}
			}
			projector[i][j] -= value;
		}
	}

	return projector;
}

function buildWeakLocalLaplacian(Mf) {
	let size = Mf.length;
	let d = createMatrix(size, size);
	for (let i = 0; i < size; i++) {
		d[i][i] = -1.0;
		d[i][(i + 1) % size] = 1.0;
	}

	let md = createMatrix(size, size);
	for (let i = 0; i < size; i++) {
		for (let j = 0; j < size; j++) {
			let sum = 0.0;
			for (let k = 0; k < size; k++) {
				sum += Mf[i][k] * d[k][j];
			}
			md[i][j] = sum;
		}
	}

	let result = createMatrix(size, size);
	for (let i = 0; i < size; i++) {
		for (let j = 0; j < size; j++) {
			let sum = 0.0;
			for (let k = 0; k < size; k++) {
				sum += d[k][i] * md[k][j];
			}
			result[i][j] = sum;
		}
	}

	return result;
}

function quadraticForm(A, x) {
	let size = A.length;
	let sum = 0.0;
	for (let i = 0; i < size; i++) {
		for (let j = 0; j < size; j++) {
			sum += x.get(i, 0) * A[i][j] * x.get(j, 0);
		}
	}
	return sum;
}

function buildTangentBasis(normal) {
	let helper = Math.abs(normal.x) < 0.9 ? new Vector(1, 0, 0) : new Vector(0, 1, 0);
	let t1 = normal.cross(helper);
	if (t1.norm() === 0) {
		helper = new Vector(0, 0, 1);
		t1 = normal.cross(helper);
	}
	t1.normalize();
	let t2 = normal.cross(t1).unit();
	return { t1: t1, t2: t2 };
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
