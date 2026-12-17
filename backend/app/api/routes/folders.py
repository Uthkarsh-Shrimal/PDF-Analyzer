from datetime import datetime, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pymongo.errors import DuplicateKeyError

from app.api.dependencies import get_current_user
from app.schemas.documents import FolderCreate, FolderResponse, FolderUpdate

router = APIRouter(prefix="/folders", tags=["folders"], dependencies=[Depends(get_current_user)])


def _folder_response(item: dict) -> FolderResponse:
    return FolderResponse(
        id=str(item["_id"]), name=item["name"],
        parent_id=str(item["parent_id"]) if item.get("parent_id") else None,
        created_at=item["created_at"], updated_at=item["updated_at"],
    )


def _parse_id(value: str) -> ObjectId:
    if not ObjectId.is_valid(value):
        raise HTTPException(status_code=404, detail="Folder not found.")
    return ObjectId(value)


@router.get("", response_model=list[FolderResponse])
async def list_folders(request: Request) -> list[FolderResponse]:
    cursor = request.app.state.folders.find({"owner_id": request.state.owner_id}).sort([("name", 1)])
    return [_folder_response(item) async for item in cursor]


@router.post("", response_model=FolderResponse, status_code=status.HTTP_201_CREATED)
async def create_folder(payload: FolderCreate, request: Request) -> FolderResponse:
    owner = request.state.owner_id
    parent_id = _parse_id(payload.parent_id) if payload.parent_id else None
    if parent_id and await request.app.state.folders.find_one({"_id": parent_id, "owner_id": owner}) is None:
        raise HTTPException(status_code=404, detail="Parent folder not found.")
    now = datetime.now(timezone.utc)
    item = {"_id": ObjectId(), "owner_id": owner, "name": payload.name.strip(), "parent_id": parent_id, "created_at": now, "updated_at": now}
    try:
        await request.app.state.folders.insert_one(item)
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail="A folder with that name already exists here.") from error
    return _folder_response(item)


@router.patch("/{folder_id}", response_model=FolderResponse)
async def rename_folder(folder_id: str, payload: FolderUpdate, request: Request) -> FolderResponse:
    owner = request.state.owner_id
    oid = _parse_id(folder_id)
    try:
        item = await request.app.state.folders.find_one_and_update(
            {"_id": oid, "owner_id": owner},
            {"$set": {"name": payload.name.strip(), "updated_at": datetime.now(timezone.utc)}},
            return_document=True,
        )
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail="A folder with that name already exists here.") from error
    if item is None:
        raise HTTPException(status_code=404, detail="Folder not found.")
    return _folder_response(item)


@router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(folder_id: str, request: Request) -> Response:
    owner = request.state.owner_id
    root_id = _parse_id(folder_id)
    if await request.app.state.folders.find_one({"_id": root_id, "owner_id": owner}) is None:
        raise HTTPException(status_code=404, detail="Folder not found.")
    descendants = {root_id}
    frontier = [root_id]
    while frontier:
        children = [item["_id"] async for item in request.app.state.folders.find(
            {"owner_id": owner, "parent_id": {"$in": frontier}}, {"_id": 1}
        )]
        frontier = [item for item in children if item not in descendants]
        descendants.update(frontier)
    folder_ids = [str(item) for item in descendants]
    await request.app.state.documents.update_many(
        {"owner_id": owner, "folder_id": {"$in": folder_ids}}, {"$unset": {"folder_id": ""}}
    )
    await request.app.state.folders.delete_many({"owner_id": owner, "_id": {"$in": list(descendants)}})
    return Response(status_code=status.HTTP_204_NO_CONTENT)
