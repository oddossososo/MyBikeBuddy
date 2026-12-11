(() => {
  "use strict";
  let viewer=null, marker=null, route=null, accuracyRing=null, visible=false, lastPosition=null, lastAccuracy=null, lastPoints=[], cameraHeight=1200, zoomFloor=900, lastBackoffAt=0, terrainReady=false, buildingsReady=false;
  function backOffFromMissingTiles(source){
    if(!viewer)return;
    const height=viewer.camera.positionCartographic.height||cameraHeight;
    const now=Date.now();
    if(now-lastBackoffAt<2500||height>250000)return;
    lastBackoffAt=now;
    const nextFloor=Math.min(250000,Math.max(zoomFloor,height*1.65,500));
    if(nextFloor<=zoomFloor)return;
    zoomFloor=nextFloor;
    viewer.scene.screenSpaceCameraController.minimumZoomDistance=zoomFloor;
    cameraHeight=Math.max(cameraHeight,zoomFloor);
    if(lastPosition){
      viewer.camera.cancelFlight();
      viewer.camera.flyTo({
        destination:Cesium.Cartesian3.fromDegrees(lastPosition.longitude,lastPosition.latitude,zoomFloor),
        orientation:{heading:viewer.camera.heading,pitch:Cesium.Math.toRadians(-48),roll:0},
        duration:.45
      });
    }
    status(`Map detail unavailable · zoom limited · ${source} fallback`);
  }
  const el=()=>document.getElementById("rideGlobe");
  function status(message){const node=document.getElementById("mapStatus");if(node)node.textContent=message;}
  function dataStatus(message){const node=document.getElementById("mapDataStatus");if(node)node.textContent=message;}
  function init(){
    const host=el();
    if(!host||!window.Cesium){status("3D library unavailable · using 2D map");dataStatus("3D globe library unavailable · 2D map remains available");return false;}
    try{
      viewer=new Cesium.Viewer(host,{
        animation:false,timeline:false,baseLayerPicker:false,geocoder:false,
        homeButton:false,sceneModePicker:false,navigationHelpButton:false,
        fullscreenButton:false,infoBox:false,selectionIndicator:false,
        baseLayer:false,terrainProvider:new Cesium.EllipsoidTerrainProvider(),
        scene3DOnly:true,shouldAnimate:true
      });
      // Keep a lightweight global street-map layer underneath satellite imagery.
      // If the satellite provider repeatedly fails, hide it rather than leaving a blank globe.
      const fallbackProvider=new Cesium.UrlTemplateImageryProvider({
        url:"https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        credit:"© OpenStreetMap contributors",
        maximumLevel:19
      });
      viewer.imageryLayers.addImageryProvider(fallbackProvider);
      let fallbackTileErrors=0;
      fallbackProvider.errorEvent.addEventListener(error=>{
        fallbackTileErrors++;
        console.warn("MyBikeBuddy fallback imagery tile error:",error);
        if(fallbackTileErrors>=4){
          backOffFromMissingTiles("street-map");
          fallbackTileErrors=0;
        }
      });
      const satelliteProvider=new Cesium.UrlTemplateImageryProvider({
        url:"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        credit:"Imagery © Esri, Vantor, Earthstar Geographics, and the GIS User Community",
        maximumLevel:21
      });
      const satelliteLayer=viewer.imageryLayers.addImageryProvider(satelliteProvider);
      dataStatus("Satellite imagery: loading · Terrain: loading · 3D buildings: loading");
      let satelliteTileErrors=0;
      satelliteProvider.errorEvent.addEventListener(error=>{
        satelliteTileErrors++;
        console.warn("MyBikeBuddy satellite tile error:",error);
        if(satelliteTileErrors>=4)backOffFromMissingTiles("satellite");
        if(satelliteTileErrors>=6&&satelliteLayer.show){
          satelliteLayer.show=false;
          status("Satellite imagery unavailable · global map fallback active");
        }
      });

      // Open global quantized-mesh terrain. This public service needs no token;
      // it is best-effort, so the ellipsoid remains available if it is offline.
      Cesium.CesiumTerrainProvider.fromUrl(
        "https://terrain.reearth.land/cesium-mesh/ellipsoid",
        {requestVertexNormals:true,requestWaterMask:true}
      ).then(terrain=>{
        if(!viewer)return;
        viewer.terrainProvider=terrain;
        viewer.scene.globe.depthTestAgainstTerrain=true;
        viewer.scene.globe.terrainExaggeration=1.15;
        terrainReady=true;
        dataStatus("Satellite imagery: available · Terrain: available · 3D buildings: loading");
        status("3D globe · terrain available");
      }).catch(error=>{
        console.warn("MyBikeBuddy terrain unavailable:",error);
        dataStatus("Terrain unavailable · using a flat globe; satellite and buildings may still work");
        status("3D globe · terrain fallback");
      });

      // Stream worldwide Overture / OpenStreetMap-derived 3D building meshes.
      // This is real 3D geometry (not flat grey footprint extrusions).
      Cesium.Cesium3DTileset.fromUrl("https://buildings.reearth.land/tileset.json",{
        maximumScreenSpaceError:2.5,
        maximumNumberOfLoadedTiles:900
      }).then(buildings=>{
        if(!viewer)return;
        // Cesium defaults unstyled 3D Tiles features to pure white. Apply a
        // restrained class-aware palette using Re:Earth's documented metadata.
        buildings.style=new Cesium.Cesium3DTileStyle({
          color:{conditions:[
            ['${class} === "house"','color("#ddd8cd")'],
            ['${class} === "apartments"','color("#c2c7c5")'],
            ['${class} === "industrial"','color("#9da9aa")'],
            ['${class} === "commercial"','color("#c8c2b8")'],
            ['${class} === "office"','color("#aebfc2")'],
            ['${class} === "school"','color("#d2c7ad")'],
            ['${class} === "hospital"','color("#d8d3cb")'],
            ['${subtype} === "residential"','color("#d4cec2")'],
            ['${subtype} === "commercial"','color("#c4c5c0")'],
            ['true','color("#c9cbc7")']
          ]}
        });
        buildings.shadows=Cesium.ShadowMode.ENABLED;
        viewer.scene.primitives.add(buildings);
        buildingsReady=true;
        let loadedBuildingTiles=0,failedBuildingTiles=0;
        buildings.tileLoad.addEventListener(()=>{
          loadedBuildingTiles++;
          if(loadedBuildingTiles>=3)dataStatus("Satellite imagery: available · Terrain: "+(terrainReady?"available":"loading")+" · 3D buildings: available");
        });
        buildings.tileFailed.addEventListener(event=>{
          failedBuildingTiles++;
          console.warn("MyBikeBuddy building tile failed:",event);
          if(failedBuildingTiles>=4&&loadedBuildingTiles===0)dataStatus("3D building data is not responding · imagery and terrain may still work");
          backOffFromMissingTiles("3D buildings");
        });
        dataStatus("Satellite imagery: available · Terrain: "+(terrainReady?"available":"loading")+" · 3D buildings: connected");
        status("3D globe · building tiles connected");
      }).catch(error=>{
        console.warn("MyBikeBuddy 3D buildings unavailable:",error);
        dataStatus("3D building service unavailable · satellite imagery remains available");
        status("3D globe · building fallback");
      });

      // Drive Cesium's sun from the real clock so the day/night terminator
      // follows the actual time instead of remaining fixed at a demo time.
      viewer.clock.currentTime=Cesium.JulianDate.now();
      viewer.clock.shouldAnimate=true;
      viewer.clock.multiplier=1;
      viewer.clock.clockRange=Cesium.ClockRange.UNBOUNDED;
      viewer.scene.light=new Cesium.SunLight();
      viewer.scene.globe.enableLighting=true;
      viewer.shadows=true;
      viewer.terrainShadows=Cesium.ShadowMode.ENABLED;
      viewer.scene.globe.showGroundAtmosphere=true;
      viewer.scene.skyAtmosphere.show=true;
      viewer.scene.skyAtmosphere.hueShift=0.0;
      viewer.scene.skyAtmosphere.saturationShift=0.08;
      viewer.scene.skyAtmosphere.brightnessShift=0.015;
      viewer.scene.fog.enabled=true;
      viewer.scene.fog.density=1.4e-4;
      viewer.scene.globe.atmosphereLightIntensity=10.0;
      viewer.scene.globe.depthTestAgainstTerrain=true;
      viewer.scene.highDynamicRange=true;
      viewer.resolutionScale=Math.min(window.devicePixelRatio||1,2);
      viewer.scene.msaaSamples=4;
      viewer.scene.globe.maximumScreenSpaceError=2;
      viewer.scene.screenSpaceCameraController.minimumZoomDistance=900;
      viewer.scene.screenSpaceCameraController.maximumZoomDistance=20000000;

      route=viewer.entities.add({polyline:{positions:[],width:5,material:Cesium.Color.fromCssColorString("#24d18a"),clampToGround:true}});
      marker=viewer.entities.add({
        show:false,
        position:Cesium.Cartesian3.fromDegrees(0,0,0),
        point:{pixelSize:13,color:Cesium.Color.fromCssColorString("#a5f1c1"),outlineColor:Cesium.Color.WHITE,outlineWidth:3,heightReference:Cesium.HeightReference.CLAMP_TO_GROUND},
        label:{text:"YOU",font:"bold 12px sans-serif",pixelOffset:new Cesium.Cartesian2(0,-25),fillColor:Cesium.Color.WHITE,outlineColor:Cesium.Color.BLACK,outlineWidth:3,style:Cesium.LabelStyle.FILL_AND_OUTLINE}
      });
      viewer.camera.setView({destination:Cesium.Cartesian3.fromDegrees(0,0,20000000),orientation:{heading:0,pitch:Cesium.Math.toRadians(-90),roll:0}});
      dataStatus("Satellite imagery: loading · Terrain: loading · 3D buildings: loading");
      status("3D globe · loading map data");
      return true;
    }catch(error){console.error("MyBikeBuddy 3D map:",error);status("3D map failed · using 2D map");return false;}
  }
  function update(latitude,longitude,accuracy,points,follow=true){
    if(!Number.isFinite(latitude)||!Number.isFinite(longitude))return;
    lastPosition={latitude,longitude};lastAccuracy=accuracy;lastPoints=Array.isArray(points)?points.slice(-1500):[];
    if(!viewer)return;
    const position=Cesium.Cartesian3.fromDegrees(longitude,latitude);
    marker.position=position;marker.show=true;
    const coords=lastPoints.map(p=>Cesium.Cartesian3.fromDegrees(p[1],p[0]));
    if(coords.length<2)coords.push(position);
    route.polyline.positions=coords;
    if(follow&&visible){
      viewer.camera.cancelFlight();
      viewer.camera.flyTo({
        destination:Cesium.Cartesian3.fromDegrees(longitude,latitude,Math.max(cameraHeight,zoomFloor)),
        orientation:{heading:viewer.camera.heading,pitch:Cesium.Math.toRadians(-48),roll:0},
        duration:.65
      });
    }
    if(accuracyRing){viewer.entities.remove(accuracyRing);accuracyRing=null;}
    if(Number.isFinite(accuracy)&&accuracy>0&&accuracy<500){
      accuracyRing=viewer.entities.add({position:Cesium.Cartesian3.fromDegrees(longitude,latitude),ellipse:{
        semiMajorAxis:accuracy,semiMinorAxis:accuracy,height:0,heightReference:Cesium.HeightReference.CLAMP_TO_GROUND,
        material:Cesium.Color.fromCssColorString("#42d99a").withAlpha(.13),
        outline:true,outlineColor:Cesium.Color.fromCssColorString("#24b878").withAlpha(.65)
      }});
    }
  }
  function zoomByFactor(factor){
    if(!viewer)return;
    const current=viewer.camera.positionCartographic.height||cameraHeight;
    const next=Math.max(zoomFloor,Math.min(20000000,current*factor));
    cameraHeight=next;
    if(lastPosition){
      viewer.camera.flyTo({
        destination:Cesium.Cartesian3.fromDegrees(lastPosition.longitude,lastPosition.latitude,next),
        orientation:{heading:viewer.camera.heading,pitch:Cesium.Math.toRadians(-48),roll:0},
        duration:.3
      });
    }else viewer.camera.zoomIn(current-next);
  }
  function recenter(){
    if(!viewer||!lastPosition)return;
    cameraHeight=Math.max(1200,zoomFloor);
    viewer.camera.flyTo({
      destination:Cesium.Cartesian3.fromDegrees(lastPosition.longitude,lastPosition.latitude,cameraHeight),
      orientation:{heading:viewer.camera.heading,pitch:Cesium.Math.toRadians(-48),roll:0},
      duration:.55
    });
  }
  function setVisible(value){
    visible=!!value;
    const host=el(),map=document.getElementById("rideMap"),button=document.getElementById("map3dToggle");
    if(host)host.hidden=!visible;
    if(map)map.hidden=visible;
    if(button){button.textContent=visible?"2D map":"3D globe";button.setAttribute("aria-pressed",String(visible));}
    if(visible){
      if(!viewer){
        const ready=init();
        if(!ready){
          visible=false;
          if(host)host.hidden=true;
          if(map)map.hidden=false;
          if(button){button.textContent="3D globe";button.setAttribute("aria-pressed","false");}
          if(window.maplibregl&&window.myBikeBuddyMapResize)window.myBikeBuddyMapResize();
          return;
        }
      }
      if(viewer){
        requestAnimationFrame(()=>{if(!viewer)return;viewer.resize();if(lastPosition){update(lastPosition.latitude,lastPosition.longitude,lastAccuracy,lastPoints,false);recenter();}});
        status("3D globe · loading terrain and imagery");
      }
    }else{
      const mapStatus=document.getElementById("mapStatus");
      if(mapStatus)mapStatus.textContent="Satellite · 2D map";
      if(window.maplibregl&&window.myBikeBuddyMapResize)window.myBikeBuddyMapResize();
    }
  }
  window.myBikeBuddyGlobe={init,update,setVisible,zoomByFactor,recenter,get visible(){return visible;}};
  // Create the heavy Cesium viewer only when the rider opens 3D mode.
})();