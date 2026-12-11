cmake_minimum_required(VERSION 3.22.1)
project(aecompositor_native LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(aecompositor_native SHARED
    compositor_engine.cpp
)

find_library(log-lib log)
find_library(android-lib android)
find_library(mediandk-lib mediandk)
find_library(vulkan-lib vulkan)

target_link_libraries(aecompositor_native
    ${log-lib}
    ${android-lib}
    ${mediandk-lib}
    ${vulkan-lib}
)
