"use strict";

class Vertex {
	constructor() {
		this.halfedge = undefined;
		this.index = -1;
	}

	isIsolated() {
		return this.halfedge === undefined;
	}

	degree() {
		let count = 0;
		for (let _ of this.adjacentVertices()) count++;
		return count;
	}

	adjacentVertices() {
		return new VertexVertexIterator(this.halfedge);
	}

	adjacentFaces() {
		return new VertexFaceIterator(this.halfedge);
	}

	adjacentHalfedges() {
		return new VertexHalfedgeIterator(this.halfedge);
	}

	toString() {
		return this.index;
	}
}

class Edge {
	constructor() {
		this.halfedge = undefined;
		this.index = -1;
	}

	toString() {
		return this.index;
	}
}

class Face {
	constructor() {
		this.halfedge = undefined;
		this.index = -1;
	}

	isBoundaryLoop() {
		return this.halfedge.onBoundary;
	}

	adjacentVertices() {
		return new FaceVertexIterator(this.halfedge);
	}

	adjacentHalfedges() {
		return new FaceHalfedgeIterator(this.halfedge);
	}

	toString() {
		return this.index;
	}
}

class Halfedge {
	constructor() {
		this.vertex = undefined;
		this.edge = undefined;
		this.face = undefined;
		this.corner = undefined;
		this.next = undefined;
		this.prev = undefined;
		this.twin = undefined;
		this.onBoundary = false;
		this.index = -1;
	}

	toString() {
		return this.index;
	}
}

class Corner {
	constructor() {
		this.halfedge = undefined;
		this.index = -1;
	}

	get vertex() {
		return this.halfedge.prev.vertex;
	}

	get next() {
		return this.halfedge.next.corner;
	}

	get prev() {
		return this.halfedge.prev.corner;
	}

	toString() {
		return this.index;
	}
}

class VertexVertexIterator {
	constructor(halfedge) {
		this._halfedge = halfedge;
	}

	[Symbol.iterator]() {
		return {
			current: this._halfedge,
			end: this._halfedge,
			justStarted: true,
			next() {
				if (!this.current) return { done: true };
				if (!this.justStarted && this.current === this.end) return { done: true };
				this.justStarted = false;
				let value = this.current.twin.vertex;
				this.current = this.current.twin.next;
				return { done: false, value: value };
			}
		};
	}
}

class VertexFaceIterator {
	constructor(halfedge) {
		this._halfedge = halfedge;
	}

	[Symbol.iterator]() {
		return {
			current: this._halfedge,
			end: this._halfedge,
			justStarted: true,
			next() {
				if (!this.current) return { done: true };
				while (this.current.onBoundary) {
					this.current = this.current.twin.next;
					if (this.current === this.end && !this.justStarted) return { done: true };
				}
				if (!this.justStarted && this.current === this.end) return { done: true };
				this.justStarted = false;
				let value = this.current.face;
				this.current = this.current.twin.next;
				return { done: false, value: value };
			}
		};
	}
}

class VertexHalfedgeIterator {
	constructor(halfedge) {
		this._halfedge = halfedge;
	}

	[Symbol.iterator]() {
		return {
			current: this._halfedge,
			end: this._halfedge,
			justStarted: true,
			next() {
				if (!this.current) return { done: true };
				if (!this.justStarted && this.current === this.end) return { done: true };
				this.justStarted = false;
				let value = this.current;
				this.current = this.current.twin.next;
				return { done: false, value: value };
			}
		};
	}
}

class FaceVertexIterator {
	constructor(halfedge) {
		this._halfedge = halfedge;
	}

	[Symbol.iterator]() {
		return {
			current: this._halfedge,
			end: this._halfedge,
			justStarted: true,
			next() {
				if (!this.justStarted && this.current === this.end) return { done: true };
				this.justStarted = false;
				let value = this.current.vertex;
				this.current = this.current.next;
				return { done: false, value: value };
			}
		};
	}
}

class FaceHalfedgeIterator {
	constructor(halfedge) {
		this._halfedge = halfedge;
	}

	[Symbol.iterator]() {
		return {
			current: this._halfedge,
			end: this._halfedge,
			justStarted: true,
			next() {
				if (!this.justStarted && this.current === this.end) return { done: true };
				this.justStarted = false;
				let value = this.current;
				this.current = this.current.next;
				return { done: false, value: value };
			}
		};
	}
}

class SurfaceMeshLite {
	constructor() {
		this.vertices = [];
		this.edges = [];
		this.faces = [];
		this.corners = [];
		this.halfedges = [];
		this.boundaries = [];
	}

	build(polygonSoup) {
		let positions = polygonSoup["v"];
		let indices = polygonSoup["f"];
		this.preallocateElements(positions, indices);

		let indexToVertex = new Map();
		for (let i = 0; i < positions.length; i++) {
			let v = new Vertex();
			this.vertices[i] = v;
			indexToVertex.set(i, v);
		}

		let eIndex = 0;
		let edgeCount = new Map();
		let existingHalfedges = new Map();
		let hasTwinHalfedge = new Map();
		for (let I = 0; I < indices.length; I += 3) {
			let f = new Face();
			this.faces[I / 3] = f;

			for (let J = 0; J < 3; J++) {
				this.halfedges[I + J] = new Halfedge();
			}

			for (let J = 0; J < 3; J++) {
				let K = (J + 1) % 3;
				let i = indices[I + J];
				let j = indices[I + K];
				let h = this.halfedges[I + J];

				h.next = this.halfedges[I + K];
				h.prev = this.halfedges[I + (J + 2) % 3];
				h.onBoundary = false;
				hasTwinHalfedge.set(h, false);

				let v = indexToVertex.get(i);
				h.vertex = v;
				v.halfedge = h;

				h.face = f;
				f.halfedge = h;

				if (i > j) j = [i, i = j][0];
				let key = [i, j].toString();
				if (existingHalfedges.has(key)) {
					let twin = existingHalfedges.get(key);
					h.twin = twin;
					twin.twin = h;
					h.edge = twin.edge;
					hasTwinHalfedge.set(h, true);
					hasTwinHalfedge.set(twin, true);
					edgeCount.set(key, edgeCount.get(key) + 1);
				} else {
					let e = new Edge();
					this.edges[eIndex++] = e;
					h.edge = e;
					e.halfedge = h;
					existingHalfedges.set(key, h);
					edgeCount.set(key, 1);
				}

				if (edgeCount.get(key) > 2) {
					alert("Mesh has non-manifold edges!");
					return false;
				}
			}
		}

		let hIndex = indices.length;
		let cIndex = 0;
		for (let i = 0; i < indices.length; i++) {
			let h = this.halfedges[i];
			if (!hasTwinHalfedge.get(h)) {
				let f = new Face();
				this.boundaries.push(f);

				let boundaryCycle = [];
				let he = h;
				do {
					let bH = new Halfedge();
					this.halfedges[hIndex++] = bH;
					boundaryCycle.push(bH);

					let nextHe = he.next;
					while (hasTwinHalfedge.get(nextHe)) {
						nextHe = nextHe.twin.next;
					}

					bH.vertex = nextHe.vertex;
					bH.edge = he.edge;
					bH.onBoundary = true;
					bH.face = f;
					f.halfedge = bH;
					bH.twin = he;
					he.twin = bH;
					he = nextHe;
				} while (he !== h);

				let n = boundaryCycle.length;
				for (let j = 0; j < n; j++) {
					boundaryCycle[j].next = boundaryCycle[(j + n - 1) % n];
					boundaryCycle[j].prev = boundaryCycle[(j + 1) % n];
					hasTwinHalfedge.set(boundaryCycle[j], true);
					hasTwinHalfedge.set(boundaryCycle[j].twin, true);
				}
			}

			if (!h.onBoundary) {
				let c = new Corner();
				c.halfedge = h;
				h.corner = c;
				this.corners[cIndex++] = c;
			}
		}

		if (this.hasIsolatedVertices() || this.hasIsolatedFaces() || this.hasNonManifoldVertices()) {
			return false;
		}

		this.indexElements();
		return true;
	}

	preallocateElements(positions, indices) {
		let nBoundaryHalfedges = 0;
		let sortedEdges = new Map();
		for (let I = 0; I < indices.length; I += 3) {
			for (let J = 0; J < 3; J++) {
				let K = (J + 1) % 3;
				let i = indices[I + J];
				let j = indices[I + K];
				if (i > j) j = [i, i = j][0];
				let key = [i, j].toString();
				if (sortedEdges.has(key)) nBoundaryHalfedges--;
				else {
					sortedEdges.set(key, true);
					nBoundaryHalfedges++;
				}
			}
		}

		this.vertices = new Array(positions.length);
		this.edges = new Array(sortedEdges.size);
		this.faces = new Array(indices.length / 3);
		this.halfedges = new Array(2 * sortedEdges.size);
		this.corners = new Array(2 * sortedEdges.size - nBoundaryHalfedges);
		this.boundaries = [];
	}

	hasIsolatedVertices() {
		for (let v of this.vertices) {
			if (v.isIsolated()) {
				alert("Mesh has isolated vertices!");
				return true;
			}
		}
		return false;
	}

	hasIsolatedFaces() {
		for (let f of this.faces) {
			let boundaryEdges = 0;
			for (let h of f.adjacentHalfedges()) {
				if (h.twin.onBoundary) boundaryEdges++;
			}
			if (boundaryEdges === 3) {
				alert("Mesh has isolated faces!");
				return true;
			}
		}
		return false;
	}

	hasNonManifoldVertices() {
		let adjacentFaces = new Map();
		for (let v of this.vertices) adjacentFaces.set(v, 0);

		for (let f of this.faces) {
			for (let v of f.adjacentVertices()) {
				adjacentFaces.set(v, adjacentFaces.get(v) + 1);
			}
		}

		for (let b of this.boundaries) {
			for (let v of b.adjacentVertices()) {
				adjacentFaces.set(v, adjacentFaces.get(v) + 1);
			}
		}

		for (let v of this.vertices) {
			if (adjacentFaces.get(v) !== v.degree()) return true;
		}
		return false;
	}

	indexElements() {
		let index = 0;
		for (let v of this.vertices) v.index = index++;
		index = 0;
		for (let e of this.edges) e.index = index++;
		index = 0;
		for (let f of this.faces) f.index = index++;
		index = 0;
		for (let h of this.halfedges) h.index = index++;
		index = 0;
		for (let c of this.corners) c.index = index++;
		index = 0;
		for (let b of this.boundaries) b.index = index++;
	}
}
