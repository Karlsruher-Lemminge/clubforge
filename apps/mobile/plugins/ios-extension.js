/** Extension-Ziel im Xcode-Projekt, für Mitteilungen (with-native-push) und Teilen (with-share). */
const plist = require('@expo/plist').default;

const extensionInfo = (c, extra) =>
  plist.build({
    CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)',
    CFBundleDisplayName: c.name,
    CFBundleExecutable: '$(EXECUTABLE_NAME)',
    CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: '$(PRODUCT_NAME)',
    CFBundlePackageType: 'XPC!',
    // Apple verlangt in App und Extension dieselbe Version
    CFBundleShortVersionString: c.version,
    CFBundleVersion: c.ios.buildNumber ?? '1',
    ITSAppUsesNonExemptEncryption: false,
    ...extra,
  });

/** `xcode` legt je Extension eine eigene Kopierphase an, trägt das Produkt aber immer in die erste ein. */
function dropEmptyCopyPhases(objects) {
  const phases = objects.PBXCopyFilesBuildPhase ?? {};
  const empty = Object.keys(phases).filter((id) => phases[id]?.files?.length === 0 && phases[id].dstSubfolderSpec === 13);
  for (const id of empty) {
    delete phases[id];
    delete phases[`${id}_comment`];
    for (const target of Object.values(objects.PBXNativeTarget)) {
      if (target.buildPhases) target.buildPhases = target.buildPhases.filter((p) => p.value !== id);
    }
  }
}

/** `infoPlist` braucht je Ziel einen eigenen Namen: `xcode` nimmt für gleiche Namen denselben Eintrag. */
function addExtensionTarget(c, { target: name, suffix, swift, infoPlist }) {
  const project = c.modResults;
  if (project.pbxTargetByName(name)) return; // prebuild --no-clean
  const group = project.addPbxGroup([...swift, infoPlist, `${name}.entitlements`], name, name);
  project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
  // Fehlen diese Abschnitte, lässt `xcode` die Abhängigkeit der App vom neuen Ziel still weg
  const { objects } = project.hash.project;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const bundleId = `${c.ios.bundleIdentifier}.${suffix}`;
  const target = project.addTarget(name, 'app_extension', name, bundleId);
  dropEmptyCopyPhases(objects);
  project.addBuildPhase(swift, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
  project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
  project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
  const list = objects.XCConfigurationList[target.pbxNativeTarget.buildConfigurationList];
  for (const { value } of list.buildConfigurations) {
    Object.assign(objects.XCBuildConfiguration[value].buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      CLANG_ENABLE_MODULES: 'YES',
      CODE_SIGN_ENTITLEMENTS: `${name}/${name}.entitlements`,
      CODE_SIGN_STYLE: 'Automatic',
      INFOPLIST_FILE: `${name}/${infoPlist}`,
      IPHONEOS_DEPLOYMENT_TARGET: c.ios.deploymentTarget ?? '16.4',
      PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}"`,
      SWIFT_VERSION: '5.0',
      TARGETED_DEVICE_FAMILY: '"1,2"',
      ...(c.ios.appleTeamId ? { DEVELOPMENT_TEAM: c.ios.appleTeamId } : {}),
    });
  }
}

module.exports = { addExtensionTarget, extensionInfo };
