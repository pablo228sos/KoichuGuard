"""Build the offline vector map from the OSM API bbox documented in docs/MAP.md."""
from collections import defaultdict
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

WEST, SOUTH, EAST, NORTH = 74.565, 42.871, 74.575, 42.878
root = ET.parse(sys.argv[1]).getroot()
bounds = root.find("bounds")
if tuple(float(bounds.get(k)) for k in ("minlon", "minlat", "maxlon", "maxlat")) != (WEST, SOUTH, EAST, NORTH):
    raise ValueError("Use the documented Bishkek bounding box")
nodes = {n.get("id"): ((float(n.get("lon"))-WEST)*100000, (NORTH-float(n.get("lat")))*100000)
         for n in root.findall("node")}
svg = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", viewBox="0 0 1000 700", preserveAspectRatio="none")
ET.SubElement(svg, "title").text = "Бишкек · © OpenStreetMap contributors · ODbL 1.0"
layers = defaultdict(list)
labels = {}
for way in root.findall("way"):
    tags = {tag.get("k"): tag.get("v") for tag in way.findall("tag")}
    xy = [nodes[node.get("ref")] for node in way.findall("nd")]
    if len(xy) < 2:
        continue
    closed = xy[0] == xy[-1]
    road = tags.get("highway", "")
    if tags.get("building") and closed:
        kind = "building"
    elif tags.get("natural") == "water" and closed:
        kind = "water"
    elif closed and (tags.get("leisure") in ("park", "garden", "pitch") or tags.get("landuse") in ("grass","forest","meadow","allotments")):
        kind = "green"
    elif tags.get("waterway"):
        kind = "stream"
    elif road in ("primary","secondary","tertiary","trunk"):
        kind = "artery"
    elif road in ("residential","unclassified","living_street","service"):
        kind = "street"
    elif road in ("footway","path","pedestrian","steps","cycleway"):
        kind = "trail"
    elif tags.get("railway") == "rail":
        kind = "rail"
    else:
        continue
    path = "M" + " ".join(f"{x:.1f},{y:.1f}" for x,y in xy) + ("Z" if closed else "")
    layers[kind].append(path)
    name = tags.get("name:ru") or tags.get("name")
    if name and kind in ("artery","street"):
        for a,b in zip(xy,xy[1:]):
            x,y=(a[0]+b[0])/2,(a[1]+b[1])/2
            length=(a[0]-b[0])**2+(a[1]-b[1])**2
            if 80<x<920 and 40<y<660 and length>max(2500,labels.get(name,(0,))[0]):
                labels[name]=(length,x,y)
ET.SubElement(svg,"rect",width="1000",height="700",fill="#1a292e")
styles = {"green":("#284137","none",0),"water":("#234655","none",0),
          "building":("#29383d","#38494c",.65),"trail":("none","#41524e",.85),
          "rail":("none","#61706b",1.6),"street":("none","#475859",2.8),
          "artery":("none","#62716b",5),"stream":("none","#437586",2)}
for kind,(fill,stroke,width) in styles.items():
    if layers[kind]:
        ET.SubElement(svg,"path",d=" ".join(layers[kind]),fill=fill,stroke=stroke,attrib={"stroke-width":str(width),"stroke-linejoin":"round"})
placed = []
for name,(_,x,y) in sorted(labels.items(),key=lambda item:-item[1][0]):
    if any(abs(x-a)<150 and abs(y-b)<55 for a,b in placed):
        continue
    placed.append((x,y))
    ET.SubElement(svg,"text",x=f"{x:.1f}",y=f"{y:.1f}",fill="#a2b2ad",attrib={"font-family":"sans-serif","font-size":"7","text-anchor":"middle","stroke":"#223034","stroke-width":"2","paint-order":"stroke"}).text=name
dest = Path(__file__).resolve().parents[1]/"frontend/public/assets/bishkek.svg"
ET.ElementTree(svg).write(dest,encoding="utf-8",xml_declaration=True)
print({k:len(v) for k,v in layers.items()}, "labels",len(placed))
