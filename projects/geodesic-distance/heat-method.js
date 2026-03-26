"use strict";

class SurfaceDistanceSolver {
	/**
	 * This class implements the {@link http://cs.cmu.edu/~kmcrane/Projects/HeatMethod/ heat method} to compute geodesic distance
	 * on a surface mesh.
	 * @constructor module:Projects.HeatMethod
	 * @param {module:Core.Geometry} geometry The input geometry of the mesh this class acts on.
	 * @property {module:Core.Geometry} geometry The input geometry of the mesh this class acts on.
	 * @property {Object} vertexIndex A dictionary mapping each vertex of the input mesh to a unique index.
	 * @property {module:LinearAlgebra.SparseMatrix} A The laplace matrix of the input mesh.
	 * @property {module:LinearAlgebra.SparseMatrix} F The mean curvature flow operator built on the input mesh.
	 */
	constructor(geometry, mode = SOLVER_MODE_TRIANGULATED) {
		this.geometry = geometry;
		this.mode = mode;

		this.buildOperators();
	}

	buildOperators() {
		// t ist die Zeitdauer, fuer die Waerme diffundieren darf.
		// Die Standardwahl t ~ (mittlere Kantenlaenge)^2 stammt direkt aus der Heat Method.
		let t = Math.pow(this.geometry.meanEdgeLength(), 2);

		if (this.mode === SOLVER_MODE_POLYGONAL_PAPER) {
			// Paper-Modus:
			// F = M0 + tL und L = d^T M1 d werden direkt aus den Polygonoperatoren aufgebaut.
			let paper = this.geometry.paperOperatorsData();
			this.A = paper.L;
			this.M = paper.M0;
			this.F = this.M.plus(this.A.timesReal(t));
			return;
		}

		this.M = this.geometry.massMatrix();
		this.A = this.geometry.laplaceMatrix();
		this.F = this.M.plus(this.A.timesReal(t));
	}

	/**
	 * Computes the vector field X = -∇u / |∇u|.
	 * @private
	 * @method module:Projects.HeatMethod#computeVectorField
	 * @param {module:LinearAlgebra.DenseMatrix} u A dense vector (i.e., u.nCols() == 1) representing the
	 * heat that is allowed to diffuse on the input mesh for a brief period of time.
	 * @returns {Object} A dictionary mapping each face of the input mesh to a {@link module:LinearAlgebra.Vector Vector}.
	 */
	computeVectorField(u) {
		if (this.mode === SOLVER_MODE_POLYGONAL_PAPER) {
			return undefined;
		}

		if (this.mode === SOLVER_MODE_POLYGONAL) {
			return this.computePolygonVectorField(u);
		}

		return this.computeTriangleVectorField(u);
	}

	computeTriangleVectorField(u) {
		let X = {};

		for (let face of this.geometry.mesh.faces) {
			let grad = this.geometry.triangleGradient(face, u);
			let norm = grad.norm();
			X[face] = norm > 0 ? grad.negated().over(norm) : new Vector();
		}

		return X;
	}

	computePaperDivergence(u) {
		// Schritt II/III im Polygon-Paper-Modus:
		// alpha wird pro Polygonflaeche auf Rand-Halfedges normiert,
		// danach liefert d^T M1 alpha die integrierte Divergenz auf den Vertices.
		let paper = this.geometry.paperOperatorsData();
		let alpha = DenseMatrix.zeros(paper.d.nRows(), 1);

		for (let polygon of this.geometry.polygonFaces) {
			let local = polygon.paper;
			if (!local) continue;

			let alphaLocal = this.geometry.paperNormalizedOneForm(polygon, u);
			for (let i = 0; i < local.size; i++) {
				alpha.set(alphaLocal.get(i, 0), local.offset + i, 0);
			}
		}

		return paper.d.transpose().timesDense(paper.M1.timesDense(alpha));
	}

	computePolygonVectorField(u) {
		let X = {};

		// Anders als im rein triangulierten Fall wird hier nicht jedes Dreieck separat normiert.
		// Stattdessen arbeiten wir zuerst auf den Original-Polygonflaechen der OBJ-Datei:
		// - Richtungsgradient pro Polygon bestimmen
		// - Groesse des Gradienten polygonbewusst ueber die Energieformel auswerten
		// - die resultierende Richtung an alle Teil-Dreiecke dieser Polygonflaeche vergeben
		for (let polygon of this.geometry.polygonFaces) {
			let grad = this.geometry.polygonGradient(polygon, u);
			let norm = this.geometry.polygonGradientNorm(polygon, u);

			// X = -grad(u) / |grad(u)|
			// Der Betrag wird hier nur als Existenztest benutzt; gespeichert wird die normierte Richtung.
			let field = norm > 0 && grad.norm() > 0 ? grad.negated().unit() : new Vector();

			for (let face of polygon.triangleFaces) {
				X[face] = field;
			}
		}

		return X;
	}

	/**
	 * Computes the integrated divergence ∇.X.
	 * @private
	 * @method module:Projects.HeatMethod#computeDivergence
	 * @param {Object} X The vector field -∇u / |∇u| represented by a dictionary
	 * mapping each face of the input mesh to a {@link module:LinearAlgebra.Vector Vector}.
	 * @returns {module:LinearAlgebra.DenseMatrix}
	 */
	computeDivergence(X) {
		// Aus dem normierten Vektorfeld X wird nun die integrierte Divergenz pro Vertex gebildet.
		// Dieser Schritt laeuft weiterhin auf der triangulierten Halfedge-Struktur.
		let div = DenseMatrix.zeros(this.geometry.mesh.vertices.length, 1);

		for (let v of this.geometry.mesh.vertices) {
			let sum = 0.0;
			for (let h of v.adjacentHalfedges()) {
				if (h.onBoundary) continue;

				// e1 und e2 sind die beiden Kanten des Dreiecks, die am Vertex v anliegen.
				let e1 = this.geometry.vector(h);
				let e2 = this.geometry.vector(h.prev).negated();
				let Xf = X[h.face];

				// Cotan-Formel fuer die integrierte Divergenz auf triangulierten Flaechen.
				sum += 0.5 * (
					this.geometry.cotan(h) * e1.dot(Xf) +
					this.geometry.cotan(h.prev) * e2.dot(Xf)
				);
			}

			div.set(sum, v.index, 0);
		}

		return div;
	}

	/**
	 * Shifts φ such that its minimum value is zero.
	 * @private
	 * @method module:Projects.HeatMethod#subtractMinimumDistance
	 * @param {module:LinearAlgebra.DenseMatrix} phi The (minimum 0) solution to the poisson equation Δφ = ∇.X.
	 */
	subtractMinimumDistance(phi) {
		let min = Infinity;
		for (let i = 0; i < phi.nRows(); i++) {
			min = Math.min(phi.get(i, 0), min);
		}

		for (let i = 0; i < phi.nRows(); i++) {
			phi.set(phi.get(i, 0) - min, i, 0);
		}
	}

	/**
	 * Computes the geodesic distances φ using the heat method.
	 * @method module:Projects.HeatMethod#compute
	 * @param {module:LinearAlgebra.DenseMatrix} delta A dense vector (i.e., delta.nCols() == 1) containing
	 * heat sources, i.e., u0 = δ(x).
	 * @returns {module:LinearAlgebra.DenseMatrix}
	 */
	compute(delta) {
		// Schritt I: kurze Waermediffusion loesen
		let u = this.F.chol().solvePositiveDefinite(delta);

		if (this.mode === SOLVER_MODE_POLYGONAL_PAPER) {
			let div = this.computePaperDivergence(u);
			let phi = this.A.chol().solvePositiveDefinite(div.negated());
			this.subtractMinimumDistance(phi);
			return phi;
		}

		// Schritt II: normiertes Richtungsfeld aus dem Waermegradienten erzeugen
		let X = this.computeVectorField(u);

		// Schritt III: Divergenz dieses Feldes berechnen
		let div = this.computeDivergence(X);

		// Schritt IV: Poisson-Gleichung loesen, um die Distanzfunktion phi zu erhalten
		let phi = this.A.chol().solvePositiveDefinite(div.negated());

		// since φ is unique up to an additive constant, it should
		// be shifted such that the smallest distance is zero
		this.subtractMinimumDistance(phi);

		return phi;
	}
}
