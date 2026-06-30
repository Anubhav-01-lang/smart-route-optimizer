// app.js

const map = L.map('map', { zoomControl: false, preferCanvas: true }).setView([19.076, 72.877], 13);
L.control.zoom({ position: 'bottomright' }).addTo(map);

L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
  attribution: '© OpenStreetMap & CartoDB',
  maxZoom: 19
}).addTo(map);

// State
let startCoords = null;
let endCoords = null;
let currentAlgo = 'dijkstra';
let rushHour = false;
let isAnimating = false;
let abortController = null;

const algoColors = {
  dijkstra: '#8b5cf6',
  astar: '#3b82f6',
  bfs: '#10d9a0',
  bidirectional: '#ec4899'
};

// Graph
let graph = new Map(); // id -> { coord, edges: [{to, weight, dist}] }
let graphStartId = null;
let graphEndId = null;

// Layers
let startMarker = null;
let endMarker = null;
let graphLayer = L.featureGroup().addTo(map);
let exploreLayer = L.featureGroup().addTo(map);
let pathLayer = L.featureGroup().addTo(map);
let treeLayer = L.featureGroup().addTo(map);
let blockLayer = L.featureGroup().addTo(map);
let headMarkers = [];
let quadTree = null;
let showTree = false;
let blockedNodes = new Set();

// Icons
const createIcon = (color) => L.divIcon({
  className: 'custom-icon',
  html: `<div style="width:18px;height:18px;background:${color};border:2px solid #fff;border-radius:50%;box-shadow:0 0 14px ${color};"></div>`,
  iconSize: [18, 18],
  iconAnchor: [9, 9]
});

// Setup UI Listeners
document.getElementById('speedSlider').addEventListener('input', (e) => {
  document.getElementById('speedVal').innerText = e.target.value;
});

function toggleRushHour() {
  rushHour = !rushHour;
  const btn = document.getElementById('rushHourBtn');
  btn.innerText = rushHour ? 'ON' : 'OFF';
  btn.classList.toggle('rush-on', rushHour);
  log(rushHour ? 'Rush hour activated: traffic weights updated' : 'Rush hour deactivated', 'warn');
  
  if (startCoords && endCoords && graph.size > 0 && !isAnimating) {
    findRoute();
  }
}

function toggleSpatialTree() {
  showTree = !showTree;
  const btn = document.getElementById('treeToggleBtn');
  btn.innerText = showTree ? 'ON' : 'OFF';
  btn.classList.toggle('rush-on', showTree);
  
  if (showTree && quadTree) {
    treeLayer.clearLayers();
    drawSpatialTree(quadTree);
  } else {
    treeLayer.clearLayers();
  }
}

function selectAlgo(algoId) {
  currentAlgo = algoId;
  document.querySelectorAll('.algo-chip').forEach(c => c.classList.remove('active'));
  document.getElementById('opt' + algoId.charAt(0).toUpperCase() + algoId.slice(1)).classList.add('active');
  log(`Selected Algorithm: ${algoId.toUpperCase()}`);
}

// Map Click logic
let clickMode = null;
function enableMapClick(mode) {
  clickMode = mode;
  document.getElementById('mapClickMode').style.display = 'block';
  document.getElementById('mapClickLabel').innerText = `Click map to set ${mode.toUpperCase()} point`;
  document.querySelectorAll('.fab').forEach(f => f.classList.remove('active'));
  
  if (mode === 'start') document.getElementById('fabStart').classList.add('active');
  else if (mode === 'end') document.getElementById('fabEnd').classList.add('active');
  else if (mode === 'block') document.getElementById('fabBlock').classList.add('active');
  
  map.getContainer().style.cursor = 'crosshair';
}

map.on('click', async (e) => {
  if (!clickMode) return;
  const { lat, lng } = e.latlng;
  
  if (clickMode === 'block') {
    if (!quadTree) {
      showToast('Search for a location first to load the map!', 'error');
      return;
    }
    const blockId = findNearestNode({lat, lng});
    if (blockId) {
      blockedNodes.add(blockId);
      const c = graph.get(blockId).coord;
      L.marker([c.lat, c.lng], {
        icon: L.divIcon({ className: 'custom-icon', html: `<div style="font-size:16px;">🚧</div>` })
      }).addTo(blockLayer);
      log('Roadblock placed.', 'warn');
      if (startCoords && endCoords && !isAnimating) findRoute();
    }
    return; // Stay in block mode to place multiple
  }
  
  const name = await reverseGeocode(lat, lng);
  if (clickMode === 'start') {
    startCoords = { lat, lng };
    document.getElementById('startInput').value = name;
    if (startMarker) startMarker.setLatLng([lat, lng]);
    else startMarker = L.marker([lat, lng], {icon: createIcon('#10d9a0')}).addTo(map);
  } else {
    endCoords = { lat, lng };
    document.getElementById('endInput').value = name;
    if (endMarker) endMarker.setLatLng([lat, lng]);
    else endMarker = L.marker([lat, lng], {icon: createIcon('#ef4444')}).addTo(map);
  }
  
  document.getElementById('mapClickMode').style.display = 'none';
  document.querySelectorAll('.fab').forEach(f => f.classList.remove('active'));
  map.getContainer().style.cursor = 'grab';
  clickMode = null;
  document.getElementById('mapHint').style.display = 'none';
  
  if (startCoords && endCoords && !isAnimating) {
    findRoute();
  }
});

// Geocoding
async function geocode(query) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=5`);
    return await res.json();
  } catch (e) { return []; }
}
async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`);
    const data = await res.json();
    return data.display_name ? data.display_name.split(',').slice(0, 2).join(',') : 'Selected Location';
  } catch (e) { return `${lat.toFixed(4)}, ${lng.toFixed(4)}`; }
}

// Search Inputs
['start', 'end'].forEach(type => {
  const input = document.getElementById(`${type}Input`);
  const sugg = document.getElementById(`${type}Suggestions`);
  let to;
  input.addEventListener('input', (e) => {
    clearTimeout(to);
    const val = e.target.value.trim();
    if (!val) { sugg.classList.remove('open'); return; }
    to = setTimeout(async () => {
      sugg.innerHTML = `<div class="suggestion-loading">Searching...</div>`;
      sugg.classList.add('open');
      const results = await geocode(val);
      if (!results.length) {
        sugg.innerHTML = `<div class="suggestion-loading">No results found</div>`;
        return;
      }
      sugg.innerHTML = results.map(r => `
        <div class="suggestion-item" data-lat="${r.lat}" data-lng="${r.lon}" data-name="${r.display_name}">
          <span class="suggestion-icon">📍</span>
          <div>
            <div class="suggestion-name">${r.name || r.display_name.split(',')[0]}</div>
            <div class="suggestion-sub">${r.display_name}</div>
          </div>
        </div>
      `).join('');
      
      sugg.querySelectorAll('.suggestion-item').forEach(item => {
        item.addEventListener('click', () => {
          const lat = parseFloat(item.dataset.lat);
          const lng = parseFloat(item.dataset.lng);
          const name = item.dataset.name.split(',').slice(0, 2).join(',');
          input.value = name;
          sugg.classList.remove('open');
          
          if (type === 'start') {
            startCoords = { lat, lng };
            if (startMarker) startMarker.setLatLng([lat, lng]);
            else startMarker = L.marker([lat, lng], {icon: createIcon('#10d9a0')}).addTo(map);
          } else {
            endCoords = { lat, lng };
            if (endMarker) endMarker.setLatLng([lat, lng]);
            else endMarker = L.marker([lat, lng], {icon: createIcon('#ef4444')}).addTo(map);
          }
          document.getElementById('mapHint').style.display = 'none';
          if (startCoords && endCoords) map.fitBounds([[startCoords.lat, startCoords.lng], [endCoords.lat, endCoords.lng]], {padding: [50, 50]});
        });
      });
    }, 500);
  });
  
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-block')) sugg.classList.remove('open');
  });
});

function swapLocations() {
  const startVal = document.getElementById('startInput').value;
  const endVal = document.getElementById('endInput').value;
  document.getElementById('startInput').value = endVal;
  document.getElementById('endInput').value = startVal;
  
  const tempC = startCoords;
  startCoords = endCoords;
  endCoords = tempC;
  
  if (startMarker && startCoords) startMarker.setLatLng([startCoords.lat, startCoords.lng]);
  if (endMarker && endCoords) endMarker.setLatLng([endCoords.lat, endCoords.lng]);
  if (startCoords && endCoords && !isAnimating) findRoute();
}

function useMyLocation() {
  if (!navigator.geolocation) return showToast('Geolocation not supported', 'error');
  navigator.geolocation.getCurrentPosition(async pos => {
    const lat = pos.coords.latitude, lng = pos.coords.longitude;
    startCoords = { lat, lng };
    const name = await reverseGeocode(lat, lng);
    document.getElementById('startInput').value = name;
    if (startMarker) startMarker.setLatLng([lat, lng]);
    else startMarker = L.marker([lat, lng], {icon: createIcon('#10d9a0')}).addTo(map);
    map.setView([lat, lng], 14);
    document.getElementById('mapHint').style.display = 'none';
  }, () => showToast('Failed to get location', 'error'));
}

// ── Overpass API Graph Generation ──

function haversine(c1, c2) {
  const R = 6371;
  const dLat = (c2.lat - c1.lat) * Math.PI / 180;
  const dLng = (c2.lng - c1.lng) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(c1.lat * Math.PI / 180) * Math.cos(c2.lat * Math.PI / 180) *
            Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

async function buildOverpassGraph() {
  const totalDist = haversine(startCoords, endCoords);
  if (totalDist > 10.0) {
    showToast('Distance too large! Please select points within 10km for browser performance.', 'error');
    throw new Error('Distance > 10km');
  }

  log(`Fetching real road network via Overpass API (distance: ${totalDist.toFixed(1)}km)...`, 'step');
  
  // Create bounding box with padding
  const padLat = 0.015;
  const padLng = 0.015;
  const minLat = Math.min(startCoords.lat, endCoords.lat) - padLat;
  const maxLat = Math.max(startCoords.lat, endCoords.lat) + padLat;
  const minLng = Math.min(startCoords.lng, endCoords.lng) - padLng;
  const maxLng = Math.max(startCoords.lng, endCoords.lng) + padLng;
  
  const query = `
    [out:json][timeout:25];
    (
      way["highway"](${minLat},${minLng},${maxLat},${maxLng});
    );
    (._;>;);
    out body;
  `;
  
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    body: query
  });
  
  if (!res.ok) throw new Error("Overpass API failed");
  const data = await res.json();
  
  graph.clear();
  graphLayer.clearLayers();
  blockLayer.clearLayers();
  blockedNodes.clear();
  
  const nodesMap = new Map(); // id -> {lat, lng}
  
  // Extract Nodes
  data.elements.forEach(el => {
    if (el.type === 'node') {
      nodesMap.set(el.id, { lat: el.lat, lng: el.lon });
    }
  });
  
  // Build Graph
  data.elements.forEach(el => {
    if (el.type === 'way' && el.nodes) {
      // Traffic properties based on highway type
      const hwType = el.tags && el.tags.highway ? el.tags.highway : 'residential';
      let trafficBase = 2.5; // slow
      let color = '#f97316'; // heavy/residential
      
      if (['motorway', 'trunk', 'primary'].includes(hwType)) {
        trafficBase = 1.0; color = '#22c55e'; // fast
      } else if (['secondary', 'tertiary'].includes(hwType)) {
        trafficBase = 1.5; color = '#eab308'; // moderate
      }
      
      const traffic = rushHour ? trafficBase * 1.8 : trafficBase;
      
      // Draw the entire way onto the background layer efficiently
      const wayCoords = el.nodes.map(id => nodesMap.get(id)).filter(c => c);
      if (wayCoords.length > 1) {
        L.polyline(wayCoords, {
          color: color, weight: 2, opacity: 0.35, interactive: false
        }).addTo(graphLayer);
      }
      
      // Build Adjacency List
      for (let i = 0; i < el.nodes.length - 1; i++) {
        const id1 = el.nodes[i];
        const id2 = el.nodes[i+1];
        
        if (!nodesMap.has(id1) || !nodesMap.has(id2)) continue;
        
        const c1 = nodesMap.get(id1);
        const c2 = nodesMap.get(id2);
        
        if (!graph.has(id1)) graph.set(id1, { coord: c1, edges: [] });
        if (!graph.has(id2)) graph.set(id2, { coord: c2, edges: [] });
        
        const dist = haversine(c1, c2);
        const weight = dist * traffic;
        
        graph.get(id1).edges.push({ to: id2, weight, dist, traffic });
        
        // Handle one-way (simplification: assume undirected unless specified)
        const oneway = el.tags && el.tags.oneway === 'yes';
        if (!oneway) {
          graph.get(id2).edges.push({ to: id1, weight, dist, traffic });
        }
      }
    }
  });
  
  log(`Built complex graph with ${graph.size} real intersections!`, 'info');
  
  // Build Spatial Index (QuadTree) for O(log N) node snapping
  quadTree = new QuadTree({n: maxLat, s: minLat, e: maxLng, w: minLng}, 50);
  for (let [id, node] of graph.entries()) {
    quadTree.insert({ id, lat: node.coord.lat, lng: node.coord.lng });
  }
  
  if (showTree) {
    treeLayer.clearLayers();
    drawSpatialTree(quadTree);
  }
  
  // Snap Start/End to nearest graph nodes
  graphStartId = findNearestNode(startCoords);
  graphEndId = findNearestNode(endCoords);
  
  // Snap the visual markers exactly onto the road graph
  if (graphStartId) startMarker.setLatLng([graph.get(graphStartId).coord.lat, graph.get(graphStartId).coord.lng]);
  if (graphEndId) endMarker.setLatLng([graph.get(graphEndId).coord.lat, graph.get(graphEndId).coord.lng]);
}

function findNearestNode(targetCoord) {
  if (!quadTree) return null;
  const best = quadTree.nearestNeighbor(targetCoord);
  return best.id;
}


// ── Visualization Helpers ──

function createSearchHeads(count, color) {
  headMarkers.forEach(h => h.remove());
  headMarkers = [];
  for(let i=0; i<count; i++){
    let m = L.marker([0,0], {
      icon: L.divIcon({ className: 'search-head', html: `<div class="head-glow" style="background:#fff;box-shadow:0 0 16px 6px ${color}"></div>` }),
      interactive: false
    }).addTo(exploreLayer);
    headMarkers.push(m);
  }
}
function moveSearchHead(lat, lng) {
  if (headMarkers[0]) headMarkers[0].setLatLng([lat, lng]);
}
function moveSearchHeadIndex(index, lat, lng) {
  if (headMarkers[index]) headMarkers[index].setLatLng([lat, lng]);
}
function drawExploreEdge(uCoord, vCoord, color) {
  L.polyline([[uCoord.lat, uCoord.lng], [vCoord.lat, vCoord.lng]], {
    color: color, weight: 6, className: 'explore-trail', interactive: false
  }).addTo(exploreLayer);
}

// ── Pathfinding Algorithms ──

const sleep = ms => new Promise(r => {
  const to = setTimeout(r, ms);
  if (abortController) abortController.signal.addEventListener('abort', () => {
    clearTimeout(to); r();
  });
});

async function findRoute() {
  if (!startCoords || !endCoords) return showToast('Please select Start and End', 'error');
  if (isAnimating) return;
  
  clearRouteLayers();
  document.getElementById('resultCard').style.display = 'none';
  document.getElementById('headerStats').style.display = 'none';
  
  isAnimating = true;
  document.getElementById('findBtn').disabled = true;
  document.getElementById('findBtn').innerText = 'Computing...';
  abortController = new AbortController();
  
  const algoColor = algoColors[currentAlgo];
  createSearchHeads(currentAlgo === 'bidirectional' ? 2 : 1, algoColor);
  
  try {
    // Only rebuild graph if empty or if locations moved out of bounding box
    // For safety in this demo, rebuild on every request to handle rush hour toggles perfectly
    await buildOverpassGraph();
    
    if (!graphStartId || !graphEndId) throw new Error("Could not snap points to road network.");
    
    let path = null;
    const speed = parseInt(document.getElementById('speedSlider').value);
    const delay = Math.max(1, (11 - speed) * 4); // Fast! (4ms to 40ms)
    
    // We pass numeric IDs now
    if (currentAlgo === 'dijkstra') path = await runDijkstra(graphStartId, graphEndId, delay, algoColor);
    else if (currentAlgo === 'astar') path = await runAStar(graphStartId, graphEndId, delay, algoColor);
    else if (currentAlgo === 'bfs') path = await runBFS(graphStartId, graphEndId, delay, algoColor);
    else if (currentAlgo === 'bidirectional') path = await runBidirectional(graphStartId, graphEndId, delay, algoColor);
    
    if (abortController.signal.aborted) {
      log('Search aborted.', 'warn');
      return;
    }
    
    if (path) drawFinalPath(path.pathNodes);
    else {
      log('No valid path found (unreachable areas).', 'error');
      showToast('Destination is unreachable via roads', 'error');
    }
    
  } catch (e) {
    console.error(e);
    if (e.message.includes('Distance')) return; // already handled
    log('Error during search. The API might be rate limited.', 'error');
    showToast('Failed to fetch road data', 'error');
  } finally {
    isAnimating = false;
    document.getElementById('findBtn').disabled = false;
    document.getElementById('findBtn').innerHTML = '<span>▶ &nbsp;Find Shortest Path</span><div class="btn-shine"></div>';
    abortController = null;
  }
}

async function runDijkstra(startId, endId, delay, color) {
  log(`Starting Dijkstra's Algorithm (expanding wave)...`, 'step');
  const dist = new Map();
  const prev = new Map();
  const pq = new MinPriorityQueue();
  
  dist.set(startId, 0);
  pq.push(startId, 0);
  
  let exploredCount = 0;
  
  while (!pq.isEmpty()) {
    if (abortController.signal.aborted) return null;
    
    const u = pq.pop();
    if (u === endId) break;
    
    exploredCount++;
    const uData = graph.get(u);
    if(exploredCount % 2 === 0) moveSearchHead(uData.coord.lat, uData.coord.lng);
    
    for (let edge of uData.edges) {
      const v = edge.to;
      if (blockedNodes.has(v)) continue;
      
      const alt = dist.get(u) + edge.weight;
      
      if (!dist.has(v) || alt < dist.get(v)) {
        dist.set(v, alt);
        prev.set(v, { node: u, edge });
        pq.push(v, alt);
        
        const vData = graph.get(v);
        drawExploreEdge(uData.coord, vData.coord, color);
      }
    }
    if (exploredCount % (Math.floor(11-document.getElementById('speedSlider').value)*2) === 0) await sleep(delay);
  }
  
  return reconstructPath(prev, startId, endId, exploredCount, 'Dijkstra', 'O((V+E) log V) - Weighted Optimal');
}

async function runAStar(startId, endId, delay, color) {
  log(`Starting A* Search (heuristic guided beam)...`, 'step');
  const gScore = new Map();
  const fScore = new Map();
  const prev = new Map();
  const pq = new MinPriorityQueue();
  
  const targetCoord = graph.get(endId).coord;
  
  gScore.set(startId, 0);
  fScore.set(startId, haversine(graph.get(startId).coord, targetCoord));
  pq.push(startId, fScore.get(startId));
  
  let exploredCount = 0;
  
  while (!pq.isEmpty()) {
    if (abortController.signal.aborted) return null;
    const u = pq.pop();
    if (u === endId) break;
    
    exploredCount++;
    const uData = graph.get(u);
    moveSearchHead(uData.coord.lat, uData.coord.lng);
    
    for (let edge of uData.edges) {
      const v = edge.to;
      if (blockedNodes.has(v)) continue;
      
      const tGScore = gScore.get(u) + edge.weight;
      
      if (!gScore.has(v) || tGScore < gScore.get(v)) {
        prev.set(v, { node: u, edge });
        gScore.set(v, tGScore);
        
        const vData = graph.get(v);
        const h = haversine(vData.coord, targetCoord);
        fScore.set(v, tGScore + h);
        pq.push(v, fScore.get(v));
        
        drawExploreEdge(uData.coord, vData.coord, color);
      }
    }
    if (exploredCount % (Math.floor(11-document.getElementById('speedSlider').value)*1) === 0) await sleep(delay);
  }
  return reconstructPath(prev, startId, endId, exploredCount, 'A* Search', 'O((V+E) log V) - Heuristic Optimal');
}

async function runBFS(startId, endId, delay, color) {
  log(`Starting Breadth-First Search (unweighted expansion)...`, 'step');
  const visited = new Set([startId]);
  const prev = new Map();
  const q = [startId];
  
  let exploredCount = 0;
  
  while (q.length > 0) {
    if (abortController.signal.aborted) return null;
    const u = q.shift();
    if (u === endId) break;
    
    exploredCount++;
    const uData = graph.get(u);
    if(exploredCount % 3 === 0) moveSearchHead(uData.coord.lat, uData.coord.lng);
    
    for (let edge of uData.edges) {
      const v = edge.to;
      if (blockedNodes.has(v)) continue;
      
      if (!visited.has(v)) {
        visited.add(v);
        prev.set(v, { node: u, edge });
        q.push(v);
        
        const vData = graph.get(v);
        drawExploreEdge(uData.coord, vData.coord, color);
      }
    }
    if (exploredCount % (Math.floor(11-document.getElementById('speedSlider').value)*3) === 0) await sleep(delay);
  }
  return reconstructPath(prev, startId, endId, exploredCount, 'BFS', 'O(V+E) - Unweighted Shortest');
}

async function runBidirectional(startId, endId, delay, color) {
  log(`Starting Bidirectional Dijkstra (dual wavefront)...`, 'step');
  
  const distF = new Map();
  const prevF = new Map();
  const pqF = new MinPriorityQueue();
  
  const distB = new Map();
  const prevB = new Map();
  const pqB = new MinPriorityQueue();
  
  distF.set(startId, 0);
  pqF.push(startId, 0);
  
  distB.set(endId, 0);
  pqB.push(endId, 0);
  
  let exploredCount = 0;
  let meetingNode = null;
  let bestPathCost = Infinity; 
  
  while (!pqF.isEmpty() && !pqB.isEmpty()) {
    if (abortController.signal.aborted) return null;
    
    const uF = pqF.pop();
    const distF_u = distF.get(uF);
    const uB = pqB.pop();
    const distB_u = distB.get(uB);
    
    if (distF_u + distB_u >= bestPathCost) break; 
    
    exploredCount++;
    const uFData = graph.get(uF);
    const uBData = graph.get(uB);
    
    if(exploredCount % 2 === 0) {
      moveSearchHeadIndex(0, uFData.coord.lat, uFData.coord.lng);
      moveSearchHeadIndex(1, uBData.coord.lat, uBData.coord.lng);
    }
    
    for (let edge of uFData.edges) {
      const v = edge.to;
      if (blockedNodes.has(v)) continue;
      const alt = distF_u + edge.weight;
      if (!distF.has(v) || alt < distF.get(v)) {
        distF.set(v, alt);
        prevF.set(v, { node: uF, edge });
        pqF.push(v, alt);
        const vData = graph.get(v);
        drawExploreEdge(uFData.coord, vData.coord, color);
        
        if (distB.has(v)) {
          if (alt + distB.get(v) < bestPathCost) {
            bestPathCost = alt + distB.get(v);
            meetingNode = v;
          }
        }
      }
    }
    
    for (let edge of uBData.edges) {
      const v = edge.to;
      if (blockedNodes.has(v)) continue;
      const alt = distB_u + edge.weight;
      if (!distB.has(v) || alt < distB.get(v)) {
        distB.set(v, alt);
        prevB.set(v, { node: uB, edge });
        pqB.push(v, alt);
        const vData = graph.get(v);
        drawExploreEdge(uBData.coord, vData.coord, color);
        
        if (distF.has(v)) {
          if (alt + distF.get(v) < bestPathCost) {
            bestPathCost = alt + distF.get(v);
            meetingNode = v;
          }
        }
      }
    }
    if (exploredCount % (Math.floor(11-document.getElementById('speedSlider').value)*1.5) === 0) await sleep(delay);
  }
  
  if (meetingNode) {
    let totalDist = 0; let totalWeight = 0;
    let curr = meetingNode;
    const forwardNodes = [];
    while (curr !== startId) {
      forwardNodes.push(graph.get(curr).coord);
      const p = prevF.get(curr);
      totalDist += p.edge.dist; totalWeight += p.edge.weight;
      curr = p.node;
    }
    forwardNodes.push(graph.get(startId).coord);
    forwardNodes.reverse();
    
    curr = meetingNode;
    const backwardNodes = [];
    while (curr !== endId) {
      const p = prevB.get(curr);
      curr = p.node;
      backwardNodes.push(graph.get(curr).coord);
      totalDist += p.edge.dist; totalWeight += p.edge.weight;
    }
    
    showResultCard('Bidirectional', totalDist, totalWeight, exploredCount, 'O((V+E) log V) - Dual Wave');
    return { pathNodes: [...forwardNodes, ...backwardNodes], totalDist, totalWeight };
  }
  return null;
}

function reconstructPath(prev, startId, endId, exploredCount, algoName, complexity) {
  if (!prev.has(endId)) return null;
  
  let totalDist = 0;
  let totalWeight = 0;
  const pathNodes = [];
  
  let curr = endId;
  while (curr !== startId) {
    pathNodes.push(graph.get(curr).coord);
    const p = prev.get(curr);
    totalDist += p.edge.dist;
    totalWeight += p.edge.weight;
    curr = p.node;
  }
  pathNodes.push(graph.get(startId).coord);
  pathNodes.reverse();
  
  showResultCard(algoName, totalDist, totalWeight, exploredCount, complexity);
  
  return { pathNodes, totalDist, totalWeight };
}

function drawFinalPath(pathCoords) {
  pathLayer.clearLayers();
  headMarkers.forEach(h => h.remove());
  
  const c = algoColors[currentAlgo];
  
  // Highlight border / glow
  L.polyline(pathCoords, { color: c, weight: 14, opacity: 0.35, lineJoin: 'round', interactive: false }).addTo(pathLayer);
  // Main path color
  L.polyline(pathCoords, { color: c, weight: 6, opacity: 1.0, lineJoin: 'round', interactive: false }).addTo(pathLayer);
  // Flowing ants
  L.polyline(pathCoords, { color: '#ffffff', weight: 2, opacity: 0.9, dashArray: '10, 15', className: 'path-flow', interactive: false }).addTo(pathLayer);
  
  log(`Path successfully drawn.`, 'result');
}

function showResultCard(algoName, dist, weight, explored, complexity) {
  document.getElementById('resultCard').style.display = 'block';
  document.getElementById('headerStats').style.display = 'flex';
  
  const dStr = dist.toFixed(2);
  const avgTraffic = weight / dist;
  
  let trafficLabel = '🟢 Free';
  let tColor = 'var(--green)';
  if (avgTraffic >= 3.5) { trafficLabel = '🔴 Jam'; tColor = 'var(--red)'; }
  else if (avgTraffic >= 2.0) { trafficLabel = '🟠 Heavy'; tColor = 'var(--amber)'; }
  else if (avgTraffic >= 1.4) { trafficLabel = '🟡 Moderate'; tColor = 'var(--amber)'; }
  
  // Base time at 40 km/h
  const baseTimeMin = (dist / 40) * 60; 
  // Delayed time
  const timeMin = baseTimeMin * avgTraffic;
  const delayMin = timeMin - baseTimeMin;
  
  // Update header
  document.getElementById('hDist').innerText = dStr;
  document.getElementById('hTime').innerText = Math.round(timeMin);
  document.getElementById('hNodes').innerText = explored;
  
  // Update Card
  document.getElementById('rAlgo').innerText = algoName;
  document.getElementById('rTraffic').innerText = trafficLabel;
  document.getElementById('rTraffic').style.color = tColor;
  
  document.getElementById('rDist').innerText = `${dStr} km`;
  document.getElementById('rTime').innerText = `${Math.round(timeMin)} min`;
  
  const now = new Date();
  now.setMinutes(now.getMinutes() + timeMin);
  document.getElementById('rETA').innerText = now.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
  
  document.getElementById('rBaseTime').innerText = `${Math.round(baseTimeMin)} mins`;
  document.getElementById('rDelay').innerText = delayMin > 1 ? `+${Math.round(delayMin)} mins` : 'None';
  document.getElementById('rNodesEx').innerText = explored;
  document.getElementById('rRoute').innerText = avgTraffic > 1.4 ? (avgTraffic > 3.5 ? 'Local Streets' : 'Main Road') : 'Highway';
  
  document.getElementById('rComplexity').innerText = complexity;
  
  log(`Found path: ${dStr}km in ${Math.round(timeMin)}mins (Explored: ${explored})`, 'result');
}

function clearRouteLayers() {
  exploreLayer.clearLayers();
  pathLayer.clearLayers();
  headMarkers.forEach(h => h.remove());
  headMarkers = [];
}
function clearRoute() {
  if (abortController) abortController.abort();
  clearRouteLayers();
  graphLayer.clearLayers();
  graph.clear();
  document.getElementById('resultCard').style.display = 'none';
  document.getElementById('headerStats').style.display = 'none';
  log('Map cleared.');
}
function clearLog() {
  document.getElementById('algoLog').innerHTML = '<div class="log-line log-info">Log cleared.</div>';
}
function log(msg, type='info') {
  const div = document.createElement('div');
  div.className = `log-line log-${type}`;
  div.innerText = `> ${msg}`;
  const p = document.getElementById('algoLog');
  p.appendChild(div);
  p.scrollTop = p.scrollHeight;
}
function showToast(msg, type='info') {
  const toast = document.getElementById('toast');
  toast.innerText = msg;
  toast.className = `toast show ${type}`;
  setTimeout(() => { toast.classList.remove('show'); }, 3000);
}

// Simple Min Priority Queue for Dijkstra/A*
class MinPriorityQueue {
  constructor() { this.items = []; }
  push(val, priority) {
    this.items.push({val, priority});
    this.items.sort((a,b) => a.priority - b.priority);
  }
  pop() { return this.items.shift().val; }
  isEmpty() { return this.items.length === 0; }
}

// ── Spatial Indexing (QuadTree) ──
class QuadTree {
  constructor(bounds, capacity) {
    this.bounds = bounds; // {n, s, e, w}
    this.capacity = capacity;
    this.points = []; // [{id, lat, lng}]
    this.divided = false;
  }
  insert(p) {
    if (!this.contains(p)) return false;
    if (this.points.length < this.capacity) {
      this.points.push(p);
      return true;
    }
    if (!this.divided) this.subdivide();
    return this.nw.insert(p) || this.ne.insert(p) || this.sw.insert(p) || this.se.insert(p);
  }
  subdivide() {
    const b = this.bounds;
    const midLat = (b.n + b.s) / 2;
    const midLng = (b.e + b.w) / 2;
    this.nw = new QuadTree({n: b.n, s: midLat, e: midLng, w: b.w}, this.capacity);
    this.ne = new QuadTree({n: b.n, s: midLat, e: b.e, w: midLng}, this.capacity);
    this.sw = new QuadTree({n: midLat, s: b.s, e: midLng, w: b.w}, this.capacity);
    this.se = new QuadTree({n: midLat, s: b.s, e: b.e, w: midLng}, this.capacity);
    this.divided = true;
  }
  contains(p) {
    return p.lat <= this.bounds.n && p.lat >= this.bounds.s && p.lng >= this.bounds.w && p.lng <= this.bounds.e;
  }
  
  nearestNeighbor(target, best = { dist: Infinity, id: null }) {
    for (let p of this.points) {
      const d = haversine(target, p);
      if (d < best.dist) { best.dist = d; best.id = p.id; }
    }
    if (this.divided) {
      const checkChild = (child) => {
        let dLat = 0, dLng = 0;
        if (target.lat > child.bounds.n) dLat = target.lat - child.bounds.n;
        else if (target.lat < child.bounds.s) dLat = child.bounds.s - target.lat;
        if (target.lng < child.bounds.w) dLng = child.bounds.w - target.lng;
        else if (target.lng > child.bounds.e) dLng = target.lng - child.bounds.e;
        
        const dApprox = Math.sqrt(dLat*dLat + dLng*dLng) * 111; 
        if (dApprox < best.dist) child.nearestNeighbor(target, best);
      };
      checkChild(this.nw); checkChild(this.ne); checkChild(this.sw); checkChild(this.se);
    }
    return best;
  }
}

function drawSpatialTree(node) {
  if (!node) return;
  const b = node.bounds;
  L.rectangle([[b.s, b.w], [b.n, b.e]], {
    color: '#10d9a0', weight: 1, opacity: 0.3, fillOpacity: 0.02, interactive: false
  }).addTo(treeLayer);
  
  if (node.divided) {
    drawSpatialTree(node.nw); drawSpatialTree(node.ne);
    drawSpatialTree(node.sw); drawSpatialTree(node.se);
  }
}
