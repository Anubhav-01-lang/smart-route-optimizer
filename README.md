# Smart Route Optimizer & DSA Visualizer

An interactive, high-performance web application that visualizes advanced Data Structures and Algorithms (DSA) operating on real-world map data. 

Instead of using synthetic grids or basic mazes, this project connects to the **OpenStreetMap (Overpass API)** to dynamically download the raw road network for any city in the world. It parses the data into a massive graph in the browser and visually demonstrates how modern routing engines (like Google Maps) calculate optimal paths and handle spatial indexing.

## 🚀 Features

* **Real-World Graph Parsing**: Dynamically fetches live city data via Overpass API, calculating Haversine distances to build an Adjacency List of up to 15,000+ real road intersections on the fly.
* **Algorithm Visualization**: Watch real-time, animated wavefront expansions of **Bidirectional Dijkstra**, **A* Search**, and **BFS** as they navigate physical street layouts.
* **Spatial Indexing (QuadTree)**: Implemented a custom QuadTree spatial partitioning structure from scratch. Replaced an $O(N)$ linear coordinate search with an $O(\log N)$ nearest-neighbor lookup to instantly snap user mouse clicks to valid road segments. Includes a UI toggle to mathematically visualize the QuadTree bounding boxes.
* **Traffic Simulation**: A "Rush Hour" mode that assigns base traffic weights to different road types (Motorways vs. Residential) and simulates dynamic cost recalculations.
* **High-Performance Canvas**: Utilizes Leaflet.js `preferCanvas` rendering to smoothly animate tens of thousands of DOM path elements without dropping browser frames.

## 🛠️ Technology Stack

* **Frontend**: Vanilla JavaScript (ES6+), HTML5, CSS3 (Glassmorphism & CSS Animations)
* **Map Rendering**: Leaflet.js (Canvas mode)
* **Data Source**: OpenStreetMap (OSM) / Overpass API / Nominatim Geocoding API

## 🧠 Data Structures & Algorithms Applied

1. **Adjacency Lists**: Used to represent the complex, irregular graph of physical city streets.
2. **Min-Priority Queues**: Powers the optimal node expansion in Dijkstra and A* Search.
3. **QuadTrees (Spatial Trees)**: Recursively subdivides the 2D map space based on intersection density to prune search spaces and achieve $O(\log N)$ coordinate matching.
4. **Heuristic Search (A*)**: Uses raw Haversine distances as an admissible heuristic to aggressively guide the search beam toward the destination, minimizing explored nodes.
5. **Bidirectional Search**: Maintains two separate priority queues that expand simultaneously from the Start and End nodes, halting exactly when the wavefronts intersect to guarantee optimality while drastically reducing time complexity.

## 💻 How to Run Locally

Because this project is built entirely with Vanilla JavaScript, it requires **zero** build steps, compilers, or heavy node modules!

1. Clone the repository:
   ```bash
   git clone https://github.com/yourusername/smart-route-optimizer.git
   ```
2. Navigate to the project folder:
   ```bash
   cd smart-route-optimizer
   ```
3. Open `index.html` directly in your browser, or start a simple local server:
   ```bash
   npx serve .
   ```
   *(Or use the VS Code "Live Server" extension)*

## 📸 Screenshots

*(Add your screenshots here! Take a screenshot of the A* search beam, the Bidirectional wave collision, and the QuadTree grid!)*

## 📜 License

Distributed under the MIT License. See `LICENSE` for more information.
